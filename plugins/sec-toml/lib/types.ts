export type Span = { start: number; end: number }; // Includes both delimiters.
export type Value = Span & { key: string }; // Key as written, e.g. db.password.
export type Section = { header: Span; values: Value[] };
export type Target = Span & {
  kind: 'value' | 'section';
  uri: string;
  version: number;
};
