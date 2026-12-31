import * as vscode from 'vscode';
import { basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CacheResult, isInputFile, reportView } from './profileData';

export class CacheExplorerProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'cacheExplorer.resultsView';

  private _view?: vscode.WebviewView;
  private _results?: ReturnType<typeof reportView>;
  private _document?: vscode.TextDocument;
  private _version?: number;
  private requested = 0;
  private displayed = 0;

  constructor(private readonly _extensionUri: vscode.Uri) {}

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    webviewView.onDidDispose(() => {
      if (this._view === webviewView) this._view = undefined;
    });
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    // Handle messages from the webview
    webviewView.webview.onDidReceiveMessage((data) => {
      if (webviewView !== this._view) return;
      switch (data?.type) {
        case 'ready':
          if (this._results) this.publish();
          break;
        case 'goToLine':
          if (this._document && data.reportId === this.displayed) void this._goToLine(data.file, data.line);
          break;
      }
    });
    webviewView.webview.html = this._getHtmlForWebview();
  }

  // Inline hints belong to individual documents. The shared sidebar
  // belongs to the newest successful request. Declined runs cannot supersede it.
  public async profile(document: vscode.TextDocument, run: (doc: vscode.TextDocument) => Promise<CacheResult | null>) {
    const request = ++this.requested;
    const version = document.version;
    const result = await run(document);
    if (!result || request <= this.displayed || document.isClosed || version !== document.version) return;
    this.displayed = request;
    this._document = document;
    this._version = document.version;
    this._results = reportView(result, document.languageId, document.lineCount);
    this.publish();
  }

  public invalidate(document: vscode.TextDocument) {
    if (this._document !== document) return;
    this._document = this._version = this._results = undefined;
    this.publish();
  }

  private publish() {
    this._view?.webview.postMessage({
      type: 'updateResults', results: this._results, reportId: this.displayed,
      source: this._document && basename(this._document.fileName),
    });
  }

  private async _goToLine(file: string, line: number) {
    const document = this._document;
    if (!document || document.isClosed || document.version !== this._version) {
      vscode.window.showInformationMessage('Profile the current file again to navigate to a source line.');
      return;
    }
    if (!isInputFile(file, document.languageId)) return;
    if (!Number.isSafeInteger(line) || line < 1 || line > document.lineCount) return;
    const showing = this.displayed;
    const editor = await vscode.window.showTextDocument(document);
    if (this.displayed !== showing || document.isClosed || document.version !== this._version) return;
    const position = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));
  }

  private _getHtmlForWebview(): string {
    const nonce = randomBytes(18).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <title>Hardware Explorer Results</title>
  <style nonce="${nonce}">
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      padding: 10px;
      margin: 0;
    }

    .section {
      margin-bottom: 16px;
    }

    .section-title {
      font-weight: bold;
      margin-bottom: 8px;
      color: var(--vscode-textLink-foreground);
    }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }

    .stat-box {
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      padding: 8px;
      text-align: center;
    }

    .stat-label {
      font-size: 0.85em;
      color: var(--vscode-descriptionForeground);
    }

    .stat-value {
      font-size: 1.2em;
      font-weight: bold;
    }

    .hit-rate {
      color: var(--vscode-charts-green);
    }

    .miss-rate {
      color: var(--vscode-charts-red);
    }

    .hot-lines {
      max-height: 200px;
      overflow-y: auto;
    }

    .hot-line {
      padding: 4px 8px;
      margin: 2px 0;
      background: var(--vscode-editor-background);
      border-radius: 2px;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      width: 100%;
      border: 0;
      color: inherit;
      font: inherit;
      text-align: left;
    }

    .hot-line:hover {
      background: var(--vscode-list-hoverBackground);
    }

    .hot-line-location {
      color: var(--vscode-textLink-foreground);
    }

    .hot-line-stats {
      color: var(--vscode-descriptionForeground);
    }

    .suggestion {
      padding: 8px;
      margin: 4px 0;
      border-radius: 4px;
      border-left: 3px solid;
      width: 100%;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }

    .suggestion.high {
      border-color: var(--vscode-charts-red);
      background: rgba(255, 0, 0, 0.1);
    }

    .suggestion.medium {
      border-color: var(--vscode-charts-yellow);
      background: rgba(255, 200, 0, 0.1);
    }

    .suggestion.low {
      border-color: var(--vscode-charts-blue);
      background: rgba(0, 100, 255, 0.1);
    }

    .no-results {
      text-align: center;
      padding: 20px;
      color: var(--vscode-descriptionForeground);
    }
  </style>
</head>
<body>
  <div id="content">
    <div class="no-results">
      <p>No results yet.</p>
      <p>Use <strong>Hardware Explorer: Profile Current File</strong> to analyze your code.</p>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'updateResults') {
        renderResults(message.results, message.reportId, message.source);
      }
    });

    vscode.postMessage({ type: 'ready' });

    function renderResults(results, reportId, source) {
      const goToLine = (file, line) => vscode.postMessage({ type: 'goToLine', file, line, reportId });
      const content = document.getElementById('content');
      content.replaceChildren();

      if (!results) {
        content.append(element('div', 'no-results', 'Source or settings changed. Profile the file again to see updated results.'));
        return;
      }

      if (source) content.append(element('strong', '', source));
      if (results.warning) content.append(element('p', 'warning', results.warning));

      const statsSection = section('Cache Statistics');
      const statsGrid = element('div', 'stats-grid');
      statsGrid.append(
        stat('L1 Hit Rate', results.l1Rate, 'hit-rate'),
        stat('L2 Hit Rate', results.l2Rate, 'hit-rate'),
        stat('L1 Misses', count(results.l1Misses), 'miss-rate'),
        stat('Total Events', count(results.events)),
      );
      statsSection.append(statsGrid);
      content.append(statsSection);

      if (Array.isArray(results.hotLines) && results.hotLines.length > 0) {
        const hotSection = section('Hot Lines');
        const hotLines = element('div', 'hot-lines');
        for (const line of results.hotLines) {
          const button = element('button', 'hot-line');
          button.type = 'button';
          button.append(
            element('span', 'hot-line-location', \`Line \${safeLine(line.line)}\`),
            element('span', 'hot-line-stats', \`\${count(line.misses)} misses (\${line.rate})\`),
          );
          button.addEventListener('click', () => goToLine(line.file, line.line));
          hotLines.append(button);
        }
        hotSection.append(hotLines);
        content.append(hotSection);
      }

      if (Array.isArray(results.suggestions) && results.suggestions.length > 0) {
        const suggestionSection = section('Suggestions');
        for (const suggestion of results.suggestions.slice(0, 5)) {
          const severity = ['high', 'medium', 'low'].includes(suggestion.severity) ? suggestion.severity : 'low';
          const linked = suggestion.file && suggestion.line;
          const item = element(linked ? 'button' : 'div', \`suggestion \${severity}\`);
          item.type = 'button';
          const heading = element('strong', '', String(suggestion.type || 'Suggestion'));
          item.append(heading);
          if (linked) item.append(document.createTextNode(\` at line \${safeLine(suggestion.line)}\`));
          item.append(element('div', '', String(suggestion.message || '')));
          if (suggestion.fix) item.append(element('em', '', \`Fix: \${String(suggestion.fix)}\`));
          if (linked) item.addEventListener('click', () => goToLine(suggestion.file, suggestion.line));
          suggestionSection.append(item);
        }
        content.append(suggestionSection);
      }
    }

    function element(tag, className = '', text = '') {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    function section(title) {
      const node = element('section', 'section');
      node.append(element('div', 'section-title', title));
      return node;
    }

    function stat(label, value, tone = '') {
      const node = element('div', 'stat-box');
      node.append(element('div', 'stat-label', label), element('div', \`stat-value \${tone}\`.trim(), value));
      return node;
    }

    function number(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }

    function count(value) {
      return number(value).toLocaleString();
    }

    function safeLine(value) {
      return Number.isSafeInteger(value) && value > 0 ? value : 1;
    }

  </script>
</body>
</html>`;
  }
}
