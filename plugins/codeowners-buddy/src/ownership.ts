import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type { CodeOwners, Entry, Section } from '@gitlab/codeowners';

/** Where GitLab looks for the file, relative to the repository root. */
export const CODEOWNERS_PATH = '.gitlab/CODEOWNERS';

/** The first @gitlab/codeowners release with `getOwnersDetailed()` and section metadata. */
export const MINIMUM_LIBRARY_VERSION = '0.2.3';

/** One owner exactly as reported by `CodeOwners#getOwnersDetailed()`. */
export type DetailedOwner = ReturnType<CodeOwners['getOwnersDetailed']>[number];

/** A CODEOWNERS rule (pattern line) that matches the file. */
export interface MatchedRule {
  readonly pattern: string;
  /** Owners listed on the line, or the section's default owners if the line lists none. */
  readonly owners: readonly string[];
  readonly usesSectionDefaults: boolean;
  /** Zero-based line in the CODEOWNERS file. */
  readonly line: number | undefined;
  /** Within a section the last matching rule wins; set on the earlier matches it overrides. */
  readonly overriddenBy: MatchedRule | undefined;
}

export interface SectionMatches {
  readonly name: string;
  readonly optional: boolean;
  readonly approvalsNeeded: number;
  /** The file's owners in this section, as reported by @gitlab/codeowners. */
  readonly owners: readonly DetailedOwner[];
  /** Every rule of the section that matches the file, the winning rule first. */
  readonly rules: readonly MatchedRule[];
}

export interface Ownership {
  /** Repository-relative path with `/` separators. */
  readonly file: string;
  /** Unique owners, in CODEOWNERS order. */
  readonly owners: readonly string[];
  /** Sections with matching rules or owners, in CODEOWNERS order. */
  readonly sections: readonly SectionMatches[];
}

export type ProblemKind =
  | 'unavailable' // @gitlab/codeowners cannot be imported
  | 'outdated' // the installed @gitlab/codeowners predates getOwnersDetailed()
  | 'missing' // no CODEOWNERS file
  | 'unreadable'
  | 'invalid'
  | 'failed';

export class CodeOwnersProblem extends Error {
  override name = 'CodeOwnersProblem';
  readonly kind: ProblemKind;
  /** Zero-based CODEOWNERS line the problem points at, when known. */
  readonly line: number | undefined;

  constructor(
    kind: ProblemKind,
    message: string,
    { line, ...options }: ErrorOptions & { line?: number | undefined } = {},
  ) {
    super(message, options);
    this.kind = kind;
    this.line = line;
  }

  static from(error: unknown): CodeOwnersProblem {
    return error instanceof CodeOwnersProblem
      ? error
      : new CodeOwnersProblem('failed', messageOf(error), { cause: error });
  }
}

const LINE_BREAK = /\r\n|\r|\n/;

/** A parsed CODEOWNERS file that can explain why a file has the owners it has. */
export class CodeOwnersFile {
  readonly #codeowners: CodeOwners;
  readonly #lines: ReadonlyMap<Entry, number>;

  private constructor(codeowners: CodeOwners, lines: ReadonlyMap<Entry, number>) {
    this.#codeowners = codeowners;
    this.#lines = lines;
  }

  static async load(path: string): Promise<CodeOwnersFile> {
    const { parse } = await loadLibrary();
    const [parsed, text] = await Promise.allSettled([parse(path), readFile(path, 'utf8')]);
    if (text.status === 'rejected') throw readProblem(path, text.reason);
    if (parsed.status === 'rejected') throw parseProblem(text.value, parsed.reason);
    return new CodeOwnersFile(parsed.value, locateEntries(parsed.value.sections, text.value));
  }

  /** Explains the ownership of `file`, a repository-relative path with `/` separators. */
  explain(file: string): Ownership {
    try {
      const reported = Map.groupBy(this.#codeowners.getOwnersDetailed(file), ({ section }) => section);
      // GitLab combines sections that share a name, and the library reports owners by section name.
      const sections = Map.groupBy(this.#codeowners.sections, ({ name }) => name)
        .entries()
        .map(([name, blocks]): SectionMatches => ({
          name,
          optional: blocks.every((block) => block.optional),
          approvalsNeeded: Math.max(...blocks.map((block) => block.approvalsNeeded)),
          owners: reported.get(name) ?? [],
          rules: blocks.flatMap((block) => this.#matchingRules(block, file)),
        }))
        .filter((section) => section.owners.length > 0 || section.rules.length > 0)
        .toArray();
      const owners = new Set(sections.flatMap((section) => section.owners.map(({ owner }) => owner)));
      return { file, owners: [...owners], sections };
    } catch (err) {
      throw new CodeOwnersProblem('failed', `Cannot match ${file}: ${messageOf(err)}`, { cause: err });
    }
  }

  /** Rules of one section that match `file`, the winning (last) rule first. */
  #matchingRules(section: Section, file: string): MatchedRule[] {
    const [winner, ...overridden] = section.entries.toReversed().filter((entry) => this.#matches(entry, file));
    if (!winner) return [];
    const toRule = (entry: Entry, overriddenBy?: MatchedRule): MatchedRule => ({
      pattern: entry.pattern,
      owners: entry.owners.length > 0 ? entry.owners : section.defaultOwners,
      usesSectionDefaults: entry.owners.length === 0,
      line: this.#lines.get(entry),
      overriddenBy,
    });
    const effective = toRule(winner);
    return [effective, ...overridden.map((entry) => toRule(entry, effective))];
  }

  /**
   * The library reports owners but not the rules behind them, so each rule is checked on its own:
   * the parsed file is narrowed to that single rule for the duration of one `getOwnersDetailed()`
   * call. Matching therefore always follows the library's own pattern semantics.
   */
  #matches(entry: Entry, file: string): boolean {
    const probe: Section = {
      name: '',
      optional: false,
      approvalsNeeded: 1,
      defaultOwners: ['probe'],
      entries: [entry],
    };
    using _ = swap(this.#codeowners, 'sections', [probe]);
    return this.#codeowners.getOwnersDetailed(file).length > 0;
  }
}

/**
 * The extension has no `node_modules` of its own: Node.js finds @gitlab/codeowners in the nearest
 * `node_modules` up the folder tree, normally the repository's. It is imported lazily, so a missing
 * or outdated copy becomes a visible problem instead of a failed activation.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
async function loadLibrary(): Promise<typeof import('@gitlab/codeowners')> {
  const library = await import('@gitlab/codeowners').catch((err: unknown) => {
    throw new CodeOwnersProblem('unavailable', `Cannot load @gitlab/codeowners: ${messageOf(err)}`, { cause: err });
  });

  if (typeof library.CodeOwners?.prototype.getOwnersDetailed !== 'function') {
    const location = fileURLToPath(import.meta.resolve('@gitlab/codeowners'));
    throw new CodeOwnersProblem(
      'outdated',
      `CODEOWNERS Buddy needs @gitlab/codeowners ${MINIMUM_LIBRARY_VERSION} or later, but ${location} is older.`,
    );
  }
  return library;
}

/** Sets `target[key]` to `value` until the returned resource is disposed. */
function swap<T, K extends keyof T>(target: T, key: K, value: T[K]): Disposable {
  const original = target[key];
  target[key] = value;
  return {
    [Symbol.dispose]() {
      target[key] = original;
    },
  };
}

/** Lines that @gitlab/codeowners does not skip (blank lines and comments), with zero-based indexes. */
function significantLines(text: string) {
  return text
    .split(LINE_BREAK)
    .entries()
    .map(([index, line]) => [index, line.trim()] as const)
    .filter(([, line]) => line !== '' && !line.startsWith('#'));
}

/** Maps every parsed entry to its line by walking the text the same way the library's parser does. */
function locateEntries(sections: readonly Section[], text: string): Map<Entry, number> {
  const lines = new Map<Entry, number>();
  let sectionIndex = 0;
  let entryIndex = 0;
  for (const [index] of significantLines(text)) {
    const section = sections[sectionIndex];
    if (!section) break;
    const entry = section.entries[entryIndex];
    if (entry) {
      lines.set(entry, index);
      entryIndex += 1;
    } else {
      // Every entry of the current section is placed, so this line is the next section's header.
      sectionIndex += 1;
      entryIndex = 0;
    }
  }
  return lines;
}

function readProblem(path: string, cause: unknown): CodeOwnersProblem {
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR'
    ? new CodeOwnersProblem('missing', `${path} does not exist.`, { cause })
    : new CodeOwnersProblem('unreadable', `Cannot read ${path}: ${messageOf(cause)}`, { cause });
}

function parseProblem(text: string, cause: unknown): CodeOwnersProblem {
  const message = messageOf(cause);
  // The library ends its parse errors with the offending line.
  const offending = message.split('\n\n').at(-1)?.trim();
  const line = significantLines(text).find(([, content]) => content === offending)?.[0];
  return new CodeOwnersProblem('invalid', message, { cause, line });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
