import * as vscode from 'vscode';
import WebSocket from 'ws';

import { CacheResult, isLoopbackServer, percent, validatedServerUrl } from './profileData';

const LEGACY_PROFILE_ALIASES: Record<string, string> = {
  'modern-desktop': 'intel',
  laptop: 'intel14',
  server: 'xeon',
};

export async function profileCurrentFile(
  document: vscode.TextDocument,
  options: { allowRemotePrompt?: boolean } = {},
): Promise<CacheResult | null> {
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
      const version = document.version;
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
            progress.report({ message: 'Sending code...' });

            const code = document.getText();
            const language = document.languageId === 'cpp' ? 'cpp' : document.languageId;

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
                    if (document.version !== version || document.isClosed) {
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

// Decoration types for inline annotations
const hitDecorationType = vscode.window.createTextEditorDecorationType({
  backgroundColor: 'rgba(0, 255, 0, 0.1)',
  after: {
    color: 'rgba(0, 200, 0, 0.7)',
    margin: '0 0 0 1em',
  },
});

const missDecorationType = vscode.window.createTextEditorDecorationType({
  backgroundColor: 'rgba(255, 0, 0, 0.1)',
  after: {
    color: 'rgba(200, 0, 0, 0.7)',
    margin: '0 0 0 1em',
  },
});

function applyDecorations(document: vscode.TextDocument, results: CacheResult) {
  const editor = vscode.window.visibleTextEditors.find(
    (e) => e.document === document
  );

  if (!editor || !results.hotLines) {
    return;
  }

  const hitDecorations: vscode.DecorationOptions[] = [];
  const missDecorations: vscode.DecorationOptions[] = [];

  for (const hotLine of results.hotLines) {
    if (hotLine.line <= 0 || hotLine.line > document.lineCount) {
      continue;
    }

    const line = document.lineAt(hotLine.line - 1);
    const range = new vscode.Range(line.range.end, line.range.end);

    const decoration: vscode.DecorationOptions = {
      range,
      renderOptions: {
        after: {
          contentText: ` // ${percent(hotLine.missRate)} miss rate (${hotLine.misses} misses)`,
        },
      },
    };

    if (hotLine.missRate > 0.20) {
      missDecorations.push(decoration);
    } else if (hotLine.missRate < 0.05) {
      hitDecorations.push(decoration);
    }
  }

  editor.setDecorations(hitDecorationType, hitDecorations);
  editor.setDecorations(missDecorationType, missDecorations);
}
