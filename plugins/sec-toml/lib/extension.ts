import * as vscode from 'vscode';

import type { Span, Target } from './types.ts';
import { isSecretFile, PREFIX } from './config.ts';
import * as commands from './commands.ts';
import { scanDocument } from './toml.ts';

const selector: vscode.DocumentSelector = { pattern: '**/*.sec.toml' };
const Command = {
  encode: 'secToml.encode',
  decode: 'secToml.decode',
  copy: 'secToml.copy',
} as const;

type CommandId = (typeof Command)[keyof typeof Command];

let busy = false;
function registerCommand(
  commandId: CommandId,
  handler: (target: Target) => Promise<void>,
) {
  return vscode.commands.registerCommand(commandId, async (target?: Target) => {
    if (busy || !target) return;

    busy = true;

    try {
      await handler(target);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Secret TOML: ${error instanceof Error ? error.message : 'Operation failed.'}`,
      );
    } finally {
      busy = false;
    }
  });
}

function provideCodeLenses(
  document: vscode.TextDocument,
  token: vscode.CancellationToken,
): vscode.CodeLens[] {
  if (!isSecretFile(document)) return [];

  const text = document.getText();
  const uri = document.uri.toString();
  const version = document.version;
  const lenses: vscode.CodeLens[] = [];
  // Read-only copies, such as the git: side of a diff, only offer copy.
  const editable =
    vscode.workspace.fs.isWritableFileSystem(document.uri.scheme) !== false;

  const { root, sections } = scanDocument(
    text,
    () => token.isCancellationRequested,
  );
  const isEncrypted = (span: Span) => text.startsWith(PREFIX, span.start + 1);

  function addLenses(span: Span, kind: Target['kind'], commands: CommandId[]) {
    const position = document.positionAt(span.start);
    const range = new vscode.Range(position, position);
    const target: Target = {
      start: span.start,
      end: span.end,
      kind,
      uri,
      version,
    };

    for (const it of commands) {
      lenses.push(
        new vscode.CodeLens(range, {
          title: it.split('.').at(-1) ?? '???',
          command: it,
          arguments: [target],
        }),
      );
    }
  }

  for (const span of root) {
    const toggle = isEncrypted(span) ? Command.decode : Command.encode;
    addLenses(
      span,
      'value',
      editable ? [toggle, Command.copy] : [Command.copy],
    );
  }

  for (const { header, values } of sections) {
    const commands: CommandId[] = [];
    if (editable && values.some(span => !isEncrypted(span)))
      commands.push(Command.encode);
    if (editable && values.some(isEncrypted)) commands.push(Command.decode);
    addLenses(header, 'section', commands);

    // Values in a table are encrypted together, but each can be decrypted on
    // its own, e.g. one that was encrypted with a different password.
    for (const span of values) {
      addLenses(
        span,
        'value',
        editable && isEncrypted(span)
          ? [Command.decode, Command.copy]
          : [Command.copy],
      );
    }
  }

  return token.isCancellationRequested ? [] : lenses;
}

export function activate(context: vscode.ExtensionContext): void {
  const changed = new vscode.EventEmitter<void>();

  const documentListener = vscode.workspace.onDidChangeTextDocument(event => {
    if (!isSecretFile(event.document) || !event.contentChanges.length) return;
    changed.fire();
  });

  const provider = vscode.languages.registerCodeLensProvider(selector, {
    onDidChangeCodeLenses: changed.event,
    provideCodeLenses,
  });

  context.subscriptions.push(
    changed,
    documentListener,
    provider,
    registerCommand(Command.encode, commands.encode),
    registerCommand(Command.decode, commands.decode),
    registerCommand(Command.copy, commands.copy),
  );
}
