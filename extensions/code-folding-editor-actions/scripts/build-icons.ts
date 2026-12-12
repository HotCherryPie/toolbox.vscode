/* eslint-disable ts/restrict-template-expressions */
/* eslint-disable ts/no-unsafe-member-access */
/* eslint-disable unicorn/better-dom-traversing */
/* eslint-disable ts/no-unsafe-type-assertion */

import fs from 'node:fs';
import path from 'node:path';

import type { Node } from 'ultrahtml';
import { parse, renderSync } from 'ultrahtml';

const TEMPLATES_FOLDER = path.resolve(import.meta.dirname, '../icons-src');
const OUTPUT_FOLDER = path.resolve(import.meta.dirname, '../icons');
const PICTOGRAM_STROKE = '1.5';
const NUMBER_STROKE = '1.25';
const FILL_DARK = '#ffffffcc';
const FILL_LIGHT = '#000000cc';

type Template =
  | 'shell'
  | 'fold'
  | 'unfold'
  | 'n-0'
  | 'n-1'
  | 'n-2'
  | 'n-3'
  | 'n-4'
  | 'n-5'
  | 'n-6'
  | 'n-7'
  | 'n-8'
  | 'n-9';
type Templates = Record<Template, Node>;

const out = (filename: string) => path.resolve(OUTPUT_FOLDER, filename);

const templates = Object.fromEntries(
  fs
    .readdirSync(TEMPLATES_FOLDER, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ name }) => [
      path.parse(name).name,
      parse(fs.readFileSync(path.join(TEMPLATES_FOLDER, name), 'utf8')),
    ]),
) as unknown as Templates;

fs.rmSync(OUTPUT_FOLDER, { recursive: true, force: true });
fs.mkdirSync(OUTPUT_FOLDER, { recursive: true });

const $shell = templates['shell'].children[0] as Node;
const $fold = templates['fold'].children[0].children[1] as Node;
const $unfold = templates['unfold'].children[0].children[1] as Node;

$fold.attributes['stroke-width'] = PICTOGRAM_STROKE;
$unfold.attributes['stroke-width'] = PICTOGRAM_STROKE;

for (const it of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const) {
  const $number = templates[`n-${it}`].children[0].children[1] as Node;
  $shell.attributes['stroke-width'] = NUMBER_STROKE;

  $shell.children[1] = $number;

  $shell.children[0] = $fold;

  $shell.attributes['stroke'] = FILL_LIGHT;
  fs.writeFileSync(out(`fold-${it}-light.svg`), renderSync($shell), {
    encoding: 'utf8',
  });
  $shell.attributes['stroke'] = FILL_DARK;
  fs.writeFileSync(out(`fold-${it}-dark.svg`), renderSync($shell), {
    encoding: 'utf8',
  });

  $shell.children[0] = $unfold;

  $shell.attributes['stroke'] = FILL_LIGHT;
  fs.writeFileSync(out(`unfold-${it}-light.svg`), renderSync($shell), {
    encoding: 'utf8',
  });
  $shell.attributes['stroke'] = FILL_DARK;
  fs.writeFileSync(out(`unfold-${it}-dark.svg`), renderSync($shell), {
    encoding: 'utf8',
  });
}
