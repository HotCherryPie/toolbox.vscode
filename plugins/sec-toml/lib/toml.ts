import type { Section, Span, Value } from './types.ts';

const horizontal = (ch: string | undefined) => ch === ' ' || ch === '\t';
const newline = (ch: string | undefined) => ch === '\n' || ch === '\r';

// Lexical scan, not a full TOML validator. Skip comments, quoted keys, literal
// strings and multiline strings; collect only single-line basic string values.
function afterString(text: string, start: number): number {
  const quote = text[start]!;
  const multi = text.startsWith(quote.repeat(3), start);
  let i = start + (multi ? 3 : 1);
  while (i < text.length) {
    if (!multi && newline(text[i])) return i;
    if (quote === '"' && text[i] === '\\') {
      if (!multi && newline(text[i + 1])) return i + 1;
      i += 2;
      continue;
    }
    if (text[i] === quote) {
      if (!multi) return i + 1;
      let run = 1;
      while (text[i + run] === quote) run++;
      if (run >= 3) return i + run;
      i += run;
    } else i++;
  }
  return text.length;
}

// A header is only meaningful at the beginning of a line, outside a value.
// Quoted and dotted keys may contain brackets, dots or comment markers.
const tableKey = /(?:[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\[^\r\n])*"|'[^'\r\n]*')/
  .source;
const tablePath = `${tableKey}(?:[ \\t]*\\.[ \\t]*${tableKey})*`;
const tableHeader = new RegExp(
  `^(?:\\[\\[[ \\t]*${tablePath}[ \\t]*\\]\\]|\\[[ \\t]*${tablePath}[ \\t]*\\])(?=[ \\t]*(?:#|$))`,
);

function readHeader(text: string, start: number): Span | undefined {
  let end = start;
  while (end < text.length && !newline(text[end])) end++;
  const match = tableHeader.exec(text.slice(start, end));
  return match ? { start, end: start + match[0].length } : undefined;
}

export function scanDocument(text: string, cancelled = () => false) {
  const root: Value[] = [];
  const sections: Section[] = [];
  let values = root;
  let atLineStart = true;
  let keyStart: number | undefined;
  const containers: string[] = [];
  // Where the outermost open bracket started, and how many sections come
  // before the table it is in.
  let opened = { at: 0, keep: 0 };

  // A bracket that never closes leaves the grouping of everything after it
  // unknown. Rather than guess, drop the lenses from its table onward.
  const unclosed = () => {
    sections.length = opened.keep;
    while ((root.at(-1)?.start ?? -1) > opened.at) root.pop();
    return { root, sections };
  };

  for (let i = 0; i < text.length; ) {
    if (cancelled()) return { root, sections };
    const ch = text[i];
    if (newline(ch)) {
      atLineStart = true;
      keyStart = undefined;
      i++;
      continue;
    }
    if (horizontal(ch) || (i === 0 && ch === '\ufeff')) {
      i++;
      continue;
    }
    if (atLineStart && !containers.length && ch === '[') {
      // Outside a value, a line starting with `[` can only be a table header.
      // One the pattern doesn't recognise still ends the table above, and its
      // values get no lenses instead of joining that table.
      const header = readHeader(text, i);
      values = [];
      if (header) {
        sections.push({ header, values });
        i = header.end;
      } else {
        while (i < text.length && !newline(text[i])) i++;
      }
      atLineStart = false;
      continue;
    }
    atLineStart = false;
    keyStart ??= i;

    if (ch === '#') {
      while (i < text.length && !newline(text[i])) i++;
    } else if (ch === '"' || ch === "'") {
      i = afterString(text, i);
    } else if (ch === '[' || ch === '{') {
      if (!containers.length) {
        const keep =
          sections.at(-1)?.values === values
            ? sections.length - 1
            : sections.length;
        opened = { at: i, keep };
      }
      containers.push(ch === '[' ? ']' : '}');
      keyStart = undefined;
      i++;
    } else if (ch === ']' || ch === '}') {
      if (containers.at(-1) === ch) containers.pop();
      i++;
    } else if (ch === ',') {
      keyStart = undefined;
      i++;
    } else if (ch === '=') {
      // A key/value pair never sits directly in an array: a bracket is unclosed.
      if (containers.at(-1) === ']') return unclosed();
      const key = text.slice(keyStart, i).trim();
      keyStart = undefined;
      let start = i + 1;
      while (horizontal(text[start])) start++;
      if (text[start] !== '"' || text.startsWith('"""', start)) {
        i = start;
        continue;
      }
      const end = afterString(text, start);
      const raw = text.slice(start + 1, end - 1);
      let next = end;
      while (horizontal(text[next])) next++;
      if (
        end > start + 1 &&
        text[end - 1] === '"' &&
        (next === text.length ||
          newline(text[next]) ||
          '#,}'.includes(text[next] ?? '')) &&
        !/[\r\n]/.test(raw)
      ) {
        try {
          parseBasic(raw);
          values.push({ start, end, key });
        } catch {
          /* Incomplete or invalid basic string: no lens. */
        }
      }
      i = end;
    } else i++;
  }

  return containers.length ? unclosed() : { root, sections };
}

// Retain the original scanner API for callers that don't need grouping.
export function* assignments(
  text: string,
  cancelled = () => false,
): Generator<Span> {
  const { root, sections } = scanDocument(text, cancelled);
  yield* root;
  for (const section of sections) yield* section.values;
}

// TOML basic-string escapes (including TOML 1.1's \e and \xHH).
export function parseBasic(raw: string): string {
  let result = '';
  const escapes: Readonly<Record<string, string>> = {
    b: '\b',
    t: '\t',
    n: '\n',
    f: '\f',
    r: '\r',
    e: '\x1b',
    '"': '"',
    '\\': '\\',
  };

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];

    if (ch !== '\\') {
      if (ch === '"' || /[\x00-\x08\x0a-\x1f\x7f]/.test(ch!))
        throw new Error('Invalid basic string.');
      const cp = raw.codePointAt(i)!;
      if (cp >= 0xd800 && cp <= 0xdfff)
        throw new Error('Invalid Unicode scalar.');
      result += String.fromCodePoint(cp);
      if (cp > 0xffff) i++;
      continue;
    }

    const kind = raw[++i];

    if (Object.hasOwn(escapes, kind!)) {
      result += escapes[kind!];
      continue;
    }

    const count = kind === 'u' ? 4 : kind === 'U' ? 8 : kind === 'x' ? 2 : 0;
    const hex = raw.slice(i + 1, i + 1 + count);

    if (!count || hex.length !== count || !/^[0-9a-f]+$/i.test(hex))
      throw new Error('Invalid escape.');

    const cp = Number.parseInt(hex, 16);

    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
      throw new Error('Invalid Unicode scalar.');

    result += String.fromCodePoint(cp);
    i += count;
  }

  return result;
}
