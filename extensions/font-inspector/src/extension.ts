import { window } from 'vscode';
import type { ExtensionContext } from 'vscode';

import { editorProvider } from './editor-provider.ts';

export const activate = ({ subscriptions }: ExtensionContext) => {
  subscriptions.push(
    window.registerCustomEditorProvider(
      'fontInspector.preview',
      editorProvider,
    ),
  );
};
