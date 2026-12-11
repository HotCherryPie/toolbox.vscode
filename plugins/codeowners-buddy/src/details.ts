import * as vscode from 'vscode';

import { CODEOWNERS_PATH, type MatchedRule, type Ownership, type SectionMatches } from './ownership.ts';

interface RuleItem extends vscode.QuickPickItem {
  readonly line?: number | undefined;
}

/** Lists every rule matching the file, grouped by section. Picking a rule reveals it in CODEOWNERS. */
export async function showMatches({ file, sections }: Ownership, codeowners: vscode.Uri): Promise<void> {
  if (sections.length === 0) {
    const open = await vscode.window.showInformationMessage(
      `No rule in ${CODEOWNERS_PATH} matches ${file}.`,
      'Open CODEOWNERS',
    );
    if (open) await openCodeOwners(codeowners);
    return;
  }

  const items = sections.flatMap((section): RuleItem[] => [
    { kind: vscode.QuickPickItemKind.Separator, label: describeSection(section) },
    ...section.rules.map(ruleItem),
  ]);
  const picked = await vscode.window.showQuickPick(items, {
    title: `Code owners of ${file}`,
    placeHolder: `Pick a rule to reveal it in ${CODEOWNERS_PATH}`,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (picked?.line !== undefined) await openCodeOwners(codeowners, picked.line);
}

/** Opens the CODEOWNERS file, selecting the given zero-based line. */
export async function openCodeOwners(codeowners: vscode.Uri, line?: number): Promise<void> {
  const document = await vscode.workspace.openTextDocument(codeowners);
  const selection = line === undefined ? undefined : document.lineAt(Math.min(line, document.lineCount - 1)).range;
  await vscode.window.showTextDocument(document, { selection });
}

export function describeSection({ name, optional, approvalsNeeded }: SectionMatches): string {
  return [name, optional && 'optional', approvalsNeeded > 1 && `${approvalsNeeded} approvals required`]
    .filter((part) => typeof part === 'string')
    .join(' · ');
}

function ruleItem(rule: MatchedRule): RuleItem {
  const owners = rule.owners.join(' ') || 'no owners';
  return {
    label: `${rule.overriddenBy ? '$(circle-slash)' : '$(pass-filled)'} ${rule.pattern}`,
    description: rule.usesSectionDefaults && rule.owners.length > 0 ? `${owners} (section defaults)` : owners,
    detail: [lineLabel(rule.line), ruleStatus(rule)].filter((part) => part !== undefined).join(' · '),
    line: rule.line,
  };
}

function ruleStatus({ overriddenBy }: MatchedRule): string {
  if (!overriddenBy) return 'effective rule';
  const where = overriddenBy.line === undefined ? '' : ` on line ${overriddenBy.line + 1}`;
  return `overridden by ${overriddenBy.pattern}${where}`;
}

function lineLabel(line: number | undefined): string | undefined {
  return line === undefined ? undefined : `Line ${line + 1}`;
}
