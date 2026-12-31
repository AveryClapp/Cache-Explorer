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
  const version = document.version;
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
  // Rejected automatic requests must not invalidate a confirmed manual run.
  if ((pending.get(document) ?? 0) > generation || document.version !== version || document.isClosed) return null;
  pending.set(document, generation);
  const stale = () => pending.get(document) !== generation || document.version !== version || document.isClosed;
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
        progress.report({ message: 'Connecting to server...' });
        const ws = new WebSocket(endpoint.toString());
        let settled = false;
        let cancellation: vscode.Disposable | undefined;
        const timer = setTimeout(() => finish(null, new Error('Profile request timed out')), 300000);

        function finish(result: CacheResult | null, error?: unknown) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cancellation?.dispose();
          try { ws.close(); } catch { /* transport already closed */ }
          if (error) reject(error);
          else resolve(result);
        }

        ws.on('error', error => finish(null, new Error(`Connection failed: ${error.message}`)));
        ws.on('close', () => finish(null, new Error('Connection closed unexpectedly')));
        cancellation = token.onCancellationRequested(() => {
          if (settled) return;
          try {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cancel' }));
          } catch { /* cancellation still wins if the socket is closing */ }
          finish(null);
        });

        ws.on('open', () => {
          if (settled || stale() || token.isCancellationRequested) return finish(null);
          try {
            progress.report({ message: 'Sending code...' });
            ws.send(JSON.stringify({
              code: document.getText(), language: document.languageId, config: hardwarePreset, optLevel: '-O2',
            }));
          } catch (error) { finish(null, error); }
        });

        ws.on('message', (data: WebSocket.Data) => {
          if (settled || stale() || token.isCancellationRequested) return finish(null);
          try {
            const message = JSON.parse(data.toString());
            switch (message.type) {
              case 'status':
                progress.report({ message: `${message.stage}...` });
                break;
              case 'progress': {
                const events = message.eventsProcessed ?? message.events;
                if (events != null) progress.report({ message: `Processing ${events.toLocaleString()} events...` });
                break;
              }
              case 'result': {
                const levels = message.data?.levels;
                if (levels) levels.l1d ??= levels.l1; // Multicore aggregate.
                if (!levels?.l1d || !levels?.l2) throw new Error('Invalid cache analysis result');
                if (config.get('showInlineAnnotations')) applyDecorations(document, message.data);
                finish(message.data);
                break;
              }
              case 'error':
                throw new Error(message.error || message.message || 'Unknown error');
            }
          } catch (error) { finish(null, error); }
        });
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
