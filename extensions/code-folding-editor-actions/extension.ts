import { commands } from 'vscode';
import type { ExtensionContext } from 'vscode';

const foldActions = [
  'foldAll',
  ...Array.from({ length: 9 }, (_, index) => `foldLevel${String(index + 1)}`),
];
const unfoldActions = [
  'unfoldAll',
  ...Array.from({ length: 9 }, (_, index) => `unfoldLevel${String(index + 1)}`),
];

export function activate({ subscriptions }: ExtensionContext): void {
  for (const action of [foldActions, unfoldActions].flat()) {
    subscriptions.push(
      commands.registerCommand(`foldActions.${action}`, () =>
        commands.executeCommand(`editor.${action}`),
      ),
    );
  }
}
