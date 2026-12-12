import * as vscode from 'vscode';

// Additional Authenticated Data (AAD) for AES-GCM
//  AND clue for already encoded value.
export const PREFIX = '🔒:';

export const ITERATIONS = 600_000; // Fixed for this encrypted format.
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;

export const isSecretFile = (document: vscode.TextDocument) =>
  document.uri.path.endsWith('.sec.toml');
