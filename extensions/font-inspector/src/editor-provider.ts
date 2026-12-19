import { Uri } from 'vscode';
import type { CustomReadonlyEditorProvider } from 'vscode';

export const editorProvider = {
  openCustomDocument: (uri) => ({ uri, dispose() {} }),

  resolveCustomEditor: ({ uri }, { webview }) => {
    webview.options = { localResourceRoots: [Uri.joinPath(uri, '..')] };

    const cspMeta = `default-src 'none'; font-src ${webview.cspSource}; style-src 'unsafe-inline'`;

    webview.html = `<!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta http-equiv="Content-Security-Policy" content="${cspMeta}">
          <style>
            body { font: 48px preview; }

            @font-face { font-family: preview; src: url("${webview.asWebviewUri(uri).toString()}"); }
          </style>
        </head>

        <body>
          The quick brown fox jumps over the lazy dog
        </body>
      </html>
    `;
  },
} satisfies CustomReadonlyEditorProvider;
