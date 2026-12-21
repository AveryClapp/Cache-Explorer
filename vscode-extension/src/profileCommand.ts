import * as vscode from 'vscode';
import WebSocket from 'ws';

import { CacheResult, isLoopbackServer, lineHints, validatedServerUrl } from './profileData';

const LEGACY_PROFILE_ALIASES: Record<string, string> = {
  'modern-desktop': 'intel',
  laptop: 'intel14',
  server: 'xeon',
};

export async function profileCurrentFile(
  document: vscode.TextDocument,
  options: { allowRemotePrompt?: boolean } = {},
): Promise<CacheResult | null> {
  const generation = ++nextRequest;
  pending.set(document, generation);
  const version = document.version;
  const stale = () => pending.get(document) !== generation || document.version !== version || document.isClosed;
  const config = vscode.workspace.getConfiguration('cacheExplorer');
  const serverUrl = config.get<string>('serverUrl') || 'ws://localhost:3001/ws';
  const endpoint = validatedServerUrl(serverUrl);
  if (!isLoopbackServer(endpoint)) {
    if (options.allowRemotePrompt === false) {
      throw new Error(`Automatic profiling will not send source to remote server ${endpoint.origin}`);
    }
    const choice = await vscode.window.showWarningMessage(
      `Send the complete source file to ${endpoint.origin}?`,
      { modal: true, detail: 'Only continue if you trust and control this Hardware Explorer server.' },
      'Send Source',
    );
    if (choice !== 'Send Source') return null;
  }
  const configuredProfile = config.get<string>('hardwarePreset') || 'educational';
  const hardwarePreset = LEGACY_PROFILE_ALIASES[configuredProfile] || configuredProfile;

  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Hardware Explorer',
      cancellable: true,
    },
    async (progress, token) => {
      if (stale() || token.isCancellationRequested) return null;
      return new Promise<CacheResult | null>((resolve, reject) => {
        let ws: WebSocket | null = null;
        let resolved = false;
        let timeoutHandle: NodeJS.Timeout | undefined;

        const cleanup = () => {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
            timeoutHandle = undefined;
          }
          if (ws) {
            try {
              ws.close();
            } catch {
              // Ignore close errors
            }
            ws = null;
          }
        };

        token.onCancellationRequested(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'cancel' }));
          }
          cleanup();
          if (!resolved) {
            resolved = true;
            resolve(null);
          }
        });

        try {
          progress.report({ message: 'Connecting to server...' });

          ws = new WebSocket(endpoint.toString());

          ws.on('open', () => {
            if (resolved || stale() || token.isCancellationRequested) {
              resolved = true;
              cleanup();
              resolve(null);
              return;
            }
            progress.report({ message: 'Sending code...' });

            const code = document.getText();
            const language = document.languageId;

            ws!.send(
              JSON.stringify({
                code,
                language,
                config: hardwarePreset,
                optLevel: '-O2',
              })
            );
          });

          ws.on('message', (data: WebSocket.Data) => {
            try {
              const message = JSON.parse(data.toString());

              switch (message.type) {
                case 'status':
                  progress.report({ message: `${message.stage}...` });
                  break;

                case 'progress':
                  if (message.eventsProcessed != null || message.events != null) {
                    progress.report({
                      message: `Processing ${(message.eventsProcessed ?? message.events).toLocaleString()} events...`,
                    });
                  }
                  break;

                case 'result':
                  cleanup();
                  if (!resolved) {
                    if (stale()) {
                      resolved = true;
                      resolve(null);
                      return;
                    }
                    // Multicore profiles aggregate L1 data under the l1 key.
                    const levels = message.data?.levels;
                    if (levels) levels.l1d ??= levels.l1;
                    if (!levels?.l1d || !levels?.l2) {
                      resolved = true;
                      reject(new Error('Invalid cache analysis result'));
                      return;
                    }
                    // Apply inline decorations if enabled
                    if (config.get('showInlineAnnotations')) {
                      applyDecorations(document, message.data);
                    }

                    resolved = true;
                    resolve(message.data as CacheResult);
                  }
                  break;

                case 'error':
                  cleanup();
                  if (!resolved) {
                    resolved = true;
                    reject(new Error(message.error || message.message || 'Unknown error'));
                  }
                  break;
              }
            } catch (parseError) {
              cleanup();
              if (!resolved) {
                resolved = true;
                reject(parseError);
              }
            }
          });

          ws.on('error', (error) => {
            cleanup();
            if (!resolved) {
              resolved = true;
              reject(new Error(`Connection failed: ${error.message}`));
            }
          });

          ws.on('close', () => {
            if (!resolved) {
              resolved = true;
              reject(new Error('Connection closed unexpectedly'));
            }
          });

          // Timeout after 5 minutes
          timeoutHandle = setTimeout(() => {
            if (!resolved) {
              cleanup();
              resolved = true;
              reject(new Error('Profile request timed out'));
            }
          }, 300000);
        } catch (error) {
          cleanup();
          if (!resolved) {
            resolved = true;
            reject(error);
          }
        }
      });
    }
  );
}

let nextRequest = 0;
const pending = new WeakMap<vscode.TextDocument, number>();
const hints = new Map<vscode.TextDocument, ReturnType<typeof lineHints>>();
const changed = new vscode.EventEmitter<void>();
const markers = ['testing.iconPassed', 'editorWarning.foreground', 'editorError.foreground'].map(id =>
  vscode.window.createTextEditorDecorationType({ textDecoration: 'underline', color: new vscode.ThemeColor(id) }));

function paint(editor: vscode.TextEditor) {
  const rows = hints.get(editor.document) ?? [];
  markers.forEach((marker, i) => {
    editor.setDecorations(marker, rows.filter(row => row.severity === i).map(row => ({
      range: editor.document.lineAt(row.index).range,
      hoverMessage: new vscode.MarkdownString().appendText([row.title, ...row.suggestions].join('\n')),
    })));
  });
}

function applyDecorations(document: vscode.TextDocument, results: CacheResult) {
  hints.set(document, lineHints(results, document.languageId, document.lineCount));
  vscode.window.visibleTextEditors.filter(e => e.document === document).forEach(paint);
  changed.fire();
}

export function registerAnnotations(context: vscode.ExtensionContext, invalidate: (document: vscode.TextDocument) => void) {
  function forget(document: vscode.TextDocument) {
    pending.delete(document);
    invalidate(document);
    if (!hints.delete(document)) return;
    vscode.window.visibleTextEditors.filter(e => e.document === document).forEach(paint);
    changed.fire();
  }
  const explain = 'cacheExplorer.explainLine';
  context.subscriptions.push(...markers, changed,
    vscode.commands.registerCommand(explain, (doc: vscode.TextDocument, row: ReturnType<typeof lineHints>[number]) => {
      if (vscode.window.activeTextEditor?.document !== doc || !hints.get(doc)?.includes(row)) return;
      vscode.window.showInformationMessage(row.title, {
        modal: true, detail: row.suggestions.join('\n\n'),
      });
    }),
    vscode.languages.registerCodeActionsProvider(['c', 'cpp', 'rust'], {
      provideCodeActions(document, range) {
        const row = hints.get(document)?.find(h => h.index === range.start.line && h.suggestions.length);
        if (!row) return [];
        const action = new vscode.CodeAction('Review cache suggestions for this line', vscode.CodeActionKind.QuickFix);
        action.command = { title: action.title, command: explain, arguments: [document, row] };
        return [action];
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerCodeLensProvider(['c', 'cpp', 'rust'], {
      onDidChangeCodeLenses: changed.event,
      provideCodeLenses(document) {
        return (hints.get(document) ?? []).map(row =>
          new vscode.CodeLens(document.lineAt(row.index).range, {
            title: row.title, command: row.suggestions.length ? explain : 'editor.action.showHover',
            arguments: row.suggestions.length ? [document, row] : [],
          }));
      },
    }),
    vscode.workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) forget(e.document); }),
    vscode.workspace.onDidCloseTextDocument(forget),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('cacheExplorer')) vscode.workspace.textDocuments.forEach(forget);
    }),
    vscode.window.onDidChangeVisibleTextEditors(editors => editors.forEach(paint)),
  );
}
