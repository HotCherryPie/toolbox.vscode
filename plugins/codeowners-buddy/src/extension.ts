import { posix } from 'node:path';

import * as vscode from 'vscode';

import { describeSection, openCodeOwners, showMatches } from './details.ts';
import { CODEOWNERS_PATH, CodeOwnersFile, CodeOwnersProblem, type Ownership } from './ownership.ts';

const SHOW_MATCHES = 'codeownersBuddy.showMatches';

type View =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'problem'; readonly problem: CodeOwnersProblem; readonly codeowners: vscode.Uri }
  | { readonly kind: 'ownership'; readonly ownership: Ownership; readonly codeowners: vscode.Uri };

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(new CodeOwnersBuddy());
}

class CodeOwnersBuddy implements vscode.Disposable {
  readonly #item = vscode.window.createStatusBarItem('codeownersBuddy.status', vscode.StatusBarAlignment.Right, 1000);
  /** Parsed CODEOWNERS files (or their problems) per workspace folder, until the file changes. */
  readonly #files = new Map<string, Promise<CodeOwnersFile>>();
  readonly #disposables: vscode.Disposable[];
  #view: View = { kind: 'loading' };
  #generation = 0;

  constructor() {
    this.#item.name = 'CODEOWNERS Buddy';
    this.#item.command = SHOW_MATCHES;

    const watcher = vscode.workspace.createFileSystemWatcher(`**/${CODEOWNERS_PATH}`);
    const reload = () => void this.#reload();
    this.#disposables = [
      this.#item,
      watcher,
      watcher.onDidCreate(reload),
      watcher.onDidChange(reload),
      watcher.onDidDelete(reload),
      vscode.workspace.onDidChangeWorkspaceFolders(reload),
      vscode.window.onDidChangeActiveTextEditor(() => this.#refresh()),
      vscode.commands.registerCommand(SHOW_MATCHES, () => this.#showMatches()),
    ];

    this.#render(this.#view);

    // eslint-disable-next-line sonarjs/no-async-constructor
    void this.#refresh();
  }

  dispose(): void {
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #reload(): void {
    this.#files.clear();
    void this.#refresh();
  }

  async #refresh(): Promise<void> {
    const generation = ++this.#generation;
    const view = await this.#resolveView();
    // A newer refresh may have started while this one was waiting.
    if (generation === this.#generation) this.#render(view);
  }

  async #resolveView(): Promise<View> {
    const editorUri = vscode.window.activeTextEditor?.document.uri;
    const fileUri = editorUri?.scheme === 'file' ? editorUri : undefined;
    const fileFolder = fileUri && vscode.workspace.getWorkspaceFolder(fileUri);
    // With no workspace file in the editor, still check the first folder so problems stay visible.
    const folder = fileFolder ?? vscode.workspace.workspaceFolders?.[0];
    if (!folder) return { kind: 'hidden' };

    const codeowners = vscode.Uri.joinPath(folder.uri, CODEOWNERS_PATH);
    try {
      const file = await this.#load(codeowners);
      if (!fileUri || !fileFolder) return { kind: 'hidden' };
      return { kind: 'ownership', codeowners, ownership: file.explain(posix.relative(folder.uri.path, fileUri.path)) };
    } catch (err) {
      return { kind: 'problem', codeowners, problem: CodeOwnersProblem.from(err) };
    }
  }

  #load(codeowners: vscode.Uri): Promise<CodeOwnersFile> {
    const key = codeowners.toString();
    let file = this.#files.get(key);
    if (!file) {
      file = CodeOwnersFile.load(codeowners.fsPath);
      this.#files.set(key, file);
    }
    return file;
  }

  #render(view: View): void {
    this.#view = view;
    const item = this.#item;
    const isProblem = view.kind === 'problem';
    item.backgroundColor = isProblem ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    item.color = isProblem ? new vscode.ThemeColor('statusBarItem.errorForeground') : undefined;

    switch (view.kind) {
      case 'hidden': {
        return void item.hide();
      }
      case 'loading': {
        item.text = '$(loading~spin) CODEOWNERS';
        item.tooltip = `Reading ${CODEOWNERS_PATH}…`;
        break;
      }
      case 'problem': {
        const { summary, detail } = this.#describe(view.problem);
        item.text = `$(error) ${summary}`;
        item.tooltip = `${detail}\n\nClick for details.`;
        break;
      }
      case 'ownership': {
        item.text = statusText(view.ownership);
        item.tooltip = tooltip(view.ownership);
        break;
      }
    }
    item.show();
  }

  async #showMatches(): Promise<void> {
    const view = this.#view;
    switch (view.kind) {
      case 'ownership': {
        return showMatches(view.ownership, view.codeowners);
      }
      case 'problem': {
        return this.#showProblem(view.problem, view.codeowners);
      }
      case 'loading': {
        void vscode.window.showInformationMessage(`Still reading ${CODEOWNERS_PATH}…`);
        return;
      }
      case 'hidden': {
        void vscode.window.showInformationMessage('Open a file from the workspace to see its code owners.');
        return;
      }
    }
  }

  async #showProblem(problem: CodeOwnersProblem, codeowners: vscode.Uri): Promise<void> {
    const { summary, detail } = this.#describe(problem);
    const fileExists = problem.kind === 'invalid' || problem.kind === 'failed';
    const actions = fileExists ? ['Open CODEOWNERS', 'Retry'] : ['Retry'];
    const choice = await vscode.window.showErrorMessage(summary, { modal: true, detail }, ...actions);
    if (choice === 'Retry') this.#reload();
    if (choice === 'Open CODEOWNERS') await openCodeOwners(codeowners, problem.line);
  }

  #describe({ kind, message, line }: CodeOwnersProblem): { summary: string; detail: string } {
    switch (kind) {
      case 'unavailable': {
        return {
          summary: 'Cannot load @gitlab/codeowners',
          detail: `${message}\n\nCODEOWNERS Buddy uses the copy in the repository's node_modules. Install the repository's dependencies, then retry.`,
        };
      }
      case 'outdated': {
        return {
          summary: '@gitlab/codeowners is too old',
          detail: `${message}\n\nUpgrade it in the repository's dependencies, then retry.`,
        };
      }
      case 'missing': {
        return { summary: `${CODEOWNERS_PATH} not found`, detail: message };
      }
      case 'unreadable': {
        return { summary: `Cannot read ${CODEOWNERS_PATH}`, detail: message };
      }
      case 'invalid': {
        return {
          // eslint-disable-next-line sonarjs/no-nested-template-literals
          summary: `Invalid ${CODEOWNERS_PATH}${line === undefined ? '' : ` (line ${line + 1})`}`,
          detail: message,
        };
      }
      case 'failed': {
        return { summary: `Cannot process ${CODEOWNERS_PATH}`, detail: message };
      }
    }
  }
}

function statusText({ owners }: Ownership): string {
  const [first, ...others] = owners;
  if (first === undefined) return '$(circle-slash) No code owners';
  return others.length > 0 ? `$(organization) ${first} +${others.length}` : `$(organization) ${first}`;
}

function tooltip({ file, sections }: Ownership): vscode.MarkdownString {
  const perSection = sections.map((section) => {
    const owners = section.owners.map(({ owner }) => escapeMarkdown(owner)).join(', ') || '_no owners_';
    return `**${escapeMarkdown(describeSection(section))}**: ${owners}`;
  });
  const body = perSection.length > 0 ? perSection : [`No rule in \`${CODEOWNERS_PATH}\` matches this file.`];
  return new vscode.MarkdownString(
    [`Code owners of \`${file}\``, ...body, '_Click for all matching rules._'].join('\n\n'),
  );
}

function escapeMarkdown(text: string): string {
  return text.replaceAll(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');
}
