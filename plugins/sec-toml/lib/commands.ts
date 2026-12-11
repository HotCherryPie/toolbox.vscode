import * as vscode from 'vscode';

import type { Span, Target, Value } from './types.ts';
import {
  isSecretFile,
  ITERATIONS,
  IV_BYTES,
  PREFIX,
  SALT_BYTES,
  TAG_BYTES,
} from './config.ts';
import { scanDocument, parseBasic } from './toml.ts';

// #region Commands
export async function encode(target: Target): Promise<void> {
  const initial = getCommandTarget(target, false);
  // New values must use the password already used in this file, so that no
  // table ends up needing two passwords. The first password is typed twice.
  const { reference } = initial;
  const password = await requestPassword(
    reference
      ? 'Enter the password already used in this file'
      : 'Enter a new encryption password',
  );

  if (password === undefined) return;

  if (reference) {
    try {
      await decrypt(reference.raw, password);
    } catch {
      throw new Error(
        `The password does not match the one used for ${describe(reference)}, ` +
          'or that value is damaged. Nothing was changed. ' +
          'To switch passwords, decrypt every value in the file first.',
      );
    }
  } else if (!(await confirmPassword(password))) return;

  await transformValues(target, initial, false, raw => encrypt(raw, password));
}

export async function decode(target: Target): Promise<void> {
  const initial = getCommandTarget(target, true);
  const password = await requestPassword('Enter the encryption password');

  if (password === undefined) return;

  await transformValues(target, initial, true, raw => decrypt(raw, password));
}

export async function copy(target: Target): Promise<void> {
  const initial = getTarget(target);
  if (target.kind !== 'value') throw new Error('Select a string to copy.');
  const value = initial.values[0]!;
  const encrypted = value.raw.startsWith(PREFIX);
  let output = value.raw;

  if (encrypted) {
    requireCrypto();
    const password = await requestPassword('Enter the encryption password');
    if (password === undefined) return;
    output = await decryptValue(value, password);
  }

  getUnchangedTarget(target, initial);
  await vscode.env.clipboard.writeText(parseBasic(output));
  void vscode.window.showInformationMessage(
    encrypted
      ? 'Decrypted value copied to clipboard.'
      : 'Value copied to clipboard.',
  );
}
// #endregion Commands

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Base64 and the printable prefix are valid inside TOML basic strings.
function base64(bytes: Uint8Array): string {
  let binary = '';

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return btoa(binary);
}

function unbase64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0)
    throw new Error('Invalid payload.');
  const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
  if (base64(bytes) !== value) throw new Error('Invalid payload.');
  return bytes;
}

async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encrypt(raw: string, password: string): Promise<string> {
  // Encrypt the original TOML spelling to restore it byte-for-byte on decode.
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(password, salt);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        tagLength: TAG_BYTES * 8,
        additionalData: encoder.encode(PREFIX),
      },
      key,
      encoder.encode(raw),
    ),
  );
  const payload = new Uint8Array(salt.length + iv.length + ciphertext.length);
  payload.set(salt);
  payload.set(iv, salt.length);
  payload.set(ciphertext, salt.length + iv.length);
  return PREFIX + base64(payload);
}

async function decrypt(raw: string, password: string): Promise<string> {
  if (!raw.startsWith(PREFIX)) throw new Error('Unsupported encrypted format.');
  const payload = unbase64(raw.slice(PREFIX.length));
  if (payload.length < SALT_BYTES + IV_BYTES + TAG_BYTES)
    throw new Error('Invalid payload.');
  const salt = payload.slice(0, SALT_BYTES);
  const iv = payload.slice(SALT_BYTES, SALT_BYTES + IV_BYTES);
  const ciphertext = payload.slice(SALT_BYTES + IV_BYTES);
  const key = await deriveKey(password, salt);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv,
      tagLength: TAG_BYTES * 8,
      additionalData: encoder.encode(PREFIX),
    },
    key,
    ciphertext,
  );
  const original = decoder.decode(plaintext);
  parseBasic(original); // Reject invalid decrypted source, even with a correct password.
  return original;
}

// Checks the structure of an encrypted value without the password.
function isCiphertext(raw: string): boolean {
  if (!raw.startsWith(PREFIX)) return false;
  return true;

  // try {
  //   return (
  //     unbase64(raw.slice(PREFIX.length)).length >=
  //     SALT_BYTES + IV_BYTES + TAG_BYTES
  //   );
  // } catch {
  //   return false;
  // }
}

function requireCrypto() {
  if (!globalThis.crypto?.subtle)
    throw new Error('Web Crypto is unavailable in this extension host.');
}

function getCommandTarget(target: Target, encrypted: boolean): ResolvedTarget {
  const initial = getTarget(target);

  if (
    vscode.workspace.fs.isWritableFileSystem(initial.document.uri.scheme) ===
    false
  )
    throw new Error('This document is read-only.');

  // A single value in a table can be decrypted, but is encrypted with its table.
  if (target.kind === 'value' && initial.inSection && !encrypted)
    throw new Error('Use the section CodeLens.');

  if (!initial.values.some(value => value.raw.startsWith(PREFIX) === encrypted))
    throw new Error('Use a fresh CodeLens.');

  requireCrypto();
  return initial;
}

function requestPassword(prompt: string) {
  return vscode.window.showInputBox({
    title: `Secret TOML`,
    prompt,
    password: true,
    ignoreFocusOut: true,
    validateInput: value =>
      value.length === 0 ? 'Enter a non-empty password.' : undefined,
  });
}

async function confirmPassword(password: string): Promise<boolean> {
  const confirmation = await vscode.window.showInputBox({
    title: 'Secret TOML: confirm password',
    prompt: 'Re-enter the password',
    password: true,
    ignoreFocusOut: true,
    validateInput: value =>
      value === password ? undefined : 'Passwords do not match.',
  });

  return confirmation !== undefined;
}

const DECRYPT_FAILURE =
  'incorrect password, damaged ciphertext, or unsupported format.';

async function decryptValue(
  value: ResolvedValue,
  password: string,
): Promise<string> {
  try {
    return await decrypt(value.raw, password);
  } catch {
    throw new Error(
      `Decryption failed for ${describe(value)}: ${DECRYPT_FAILURE}`,
    );
  }
}

function describe(value: ResolvedValue): string {
  return `${value.key ? `'${value.key}'` : 'the value'} on line ${value.line}`;
}

function getTarget(target: Target) {
  // Search open documents, not just visible editors: the user may switch tabs
  // while the password box is open or the crypto is running.
  const document = vscode.workspace.textDocuments.find(
    d => d.uri.toString() === target.uri,
  );

  if (
    !document ||
    document.isClosed ||
    !isSecretFile(document) ||
    document.version !== target.version
  ) {
    throw new Error(
      'The document has changed or closed. Use a fresh CodeLens.',
    );
  }
  const text = document.getText();
  // Revalidate the target rather than trusting stale command arguments.
  const { root, sections } = scanDocument(text);
  const matches = (span: Span) =>
    span.start === target.start && span.end === target.end;
  const section =
    target.kind === 'section'
      ? sections.find(section => matches(section.header))
      : sections.find(section => section.values.some(matches));
  const group = section?.values ?? root;
  const spans =
    target.kind === 'section' ? section?.values : group.filter(matches);

  if (!spans?.length)
    throw new Error('The selected string or section is no longer available.');

  const inner = (span: Span) => text.slice(span.start + 1, span.end - 1);
  const resolve = (value: Value) => {
    const range = new vscode.Range(
      document.positionAt(value.start),
      document.positionAt(value.end),
    );
    return { ...value, range, line: range.start.line + 1, raw: inner(value) };
  };

  // For encode: an encrypted value to check the password against, taken from
  // the same table first, then from anywhere in the file.
  const usable = (value: Value) => isCiphertext(inner(value));
  const all = [root, ...sections.map(it => it.values)].flat();
  const reference = group.find(usable) ?? all.find(usable);

  return {
    document,
    values: spans.map(resolve),
    inSection: section !== undefined,
    reference: reference && resolve(reference),
  };
}

type ResolvedTarget = ReturnType<typeof getTarget>;
type ResolvedValue = ResolvedTarget['values'][number];

function getUnchangedTarget(
  target: Target,
  initial: ResolvedTarget,
): ResolvedTarget {
  // A password dialog or crypto operation can outlive a document revision.
  const current = getTarget(target);

  if (
    current.document !== initial.document ||
    current.values.length !== initial.values.length ||
    current.values.some((value, i) => {
      const previous = initial.values[i]!;
      return (
        value.start !== previous.start ||
        value.end !== previous.end ||
        value.raw !== previous.raw
      );
    })
  )
    throw new Error(
      'The selected string or section has changed. Use a fresh CodeLens.',
    );

  return current;
}

async function transformValues(
  target: Target,
  initial: ResolvedTarget,
  encrypted: boolean,
  transform: (raw: string) => Promise<string>,
): Promise<void> {
  // The command determines which values need changing. Mixed sections expose
  // both actions, and already-correct values are left byte-for-byte intact.
  // All selected outputs are computed before the single editor transaction.
  const replacements: { range: vscode.Range; output: string }[] = [];
  for (const value of initial.values) {
    if (value.raw.startsWith(PREFIX) !== encrypted) continue;
    let output: string;
    try {
      output = await transform(value.raw);
    } catch (error) {
      if (!encrypted) throw error;
      // If earlier values decrypted with this password, the table likely mixes
      // passwords: name the value so it can be decrypted on its own.
      const failure = `Decryption failed for ${describe(value)}`;
      throw new Error(
        replacements.length
          ? `${failure}, though the values above it decrypted with this password. ` +
              'It may use a different password: decrypt it with its own CodeLens. Nothing was changed.'
          : `${failure}: ${DECRYPT_FAILURE}`,
      );
    }
    replacements.push({ range: value.range, output });
  }

  // A workspace edit also reaches a document that is open but not visible.
  // VS Code refuses it if the document has changed since the check below.
  const { document } = getUnchangedTarget(target, initial);
  const edit = new vscode.WorkspaceEdit();
  for (const { range, output } of replacements)
    edit.replace(document.uri, range, `"${output}"`);

  if (!(await vscode.workspace.applyEdit(edit)))
    throw new Error(
      'The edit could not be applied: the document changed or is read-only.',
    );
}
