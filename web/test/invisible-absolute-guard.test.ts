// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
// An absolutely placed element hidden with `invisible` (visibility) still takes layout space:
// a tooltip hidden that way at the right edge gave pages a horizontal scrollbar twice (the node
// page's TooltipHint, then All clusters and fleets' tile tooltips in 1.9.0). Hide such an
// element with display:none (`hidden`, then `group-hover:block`), as TooltipHint does. This
// fails when one element of a .vue template has both `invisible` and `absolute` in its class
// or :class. Allowed: `inset-0` with them, which fills its positioned parent exactly and can't
// reach past it (TimeSeriesChart's and OwnMetricChart's canvas, kept measurable while it has no
// data); the skeletons' `invisible` isn't absolute.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return vueFiles(path);
    return entry.name.endsWith('.vue') ? [path] : [];
  });
}

/** Each opening tag of the template: its text and the line it starts on. */
export function openingTags(source: string): { text: string; line: number }[] {
  const start = source.indexOf('<template');
  const end = source.lastIndexOf('</template>');
  if (start < 0 || end < 0) return [];
  const tags: { text: string; line: number }[] = [];
  let i = start;
  while (i < end) {
    const lt = source.indexOf('<', i);
    if (lt < 0 || lt >= end) break;
    if (source.startsWith('<!--', lt)) {
      i = source.indexOf('-->', lt) + 3;
      continue;
    }
    if (!/[a-zA-Z]/.test(source[lt + 1] ?? '')) {
      i = lt + 1;
      continue;
    }
    // Up to the first `>` outside quotes: attribute values may hold `>` (`=>`, `a > b`).
    let j = lt + 1;
    let quote: string | null = null;
    for (; j < source.length; j++) {
      const ch = source[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    tags.push({ text: source.slice(lt, j + 1), line: source.slice(0, lt).split('\n').length });
    i = j + 1;
  }
  return tags;
}

/** The class words of one tag: class="…" and :class="…" (strings, arrays and object keys). */
export function classWords(tag: string): Set<string> {
  const words = new Set<string>();
  for (const m of tag.matchAll(
    /(?:^|\s)(?::class|v-bind:class|class)\s*=\s*("([^"]*)"|'([^']*)')/g,
  )) {
    const value = m[2] ?? m[3] ?? '';
    for (const w of value.split(/[\s'"`{}[\],?()!&|=<>+]+/)) {
      const word = w.replace(/:$/, '');
      if (word) words.add(word);
    }
  }
  return words;
}

const has = (words: Set<string>, utility: string) =>
  [...words].some((w) => w === utility || w.endsWith(`:${utility}`));

/** "file:line" for every element with both `invisible` and `absolute`. */
export function offenders(files: { name: string; source: string }[]): string[] {
  return files.flatMap(({ name, source }) =>
    openingTags(source)
      .filter(({ text }) => {
        const words = classWords(text);
        return has(words, 'invisible') && has(words, 'absolute') && !words.has('inset-0');
      })
      .map(({ line }) => `${name}:${line}`),
  );
}

describe('invisible + absolute guard', () => {
  it('finds no element in web/src hidden with `invisible` that is also `absolute`', () => {
    const files = vueFiles(SRC).map((path) => ({
      name: path.slice(SRC.length + 1),
      source: readFileSync(path, 'utf8'),
    }));
    expect(files.length).toBeGreaterThan(50);
    expect(offenders(files)).toEqual([]);
  });

  it('catches the 1.9.0 tile tooltip, a :class object and a variant; passes the charts', () => {
    const t = (body: string) => `<template>\n${body}\n</template>`;
    expect(
      offenders([
        {
          name: 'tip.vue',
          source: t(
            `<span role="tooltip" class="pointer-events-none invisible absolute bottom-full left-0 group-hover:visible">x</span>`,
          ),
        },
        {
          name: 'obj.vue',
          source: t(
            `<div\n  class="absolute right-0 top-full"\n  :class="{ invisible: !open }" />`,
          ),
        },
        { name: 'variant.vue', source: t(`<div class="max-lg:invisible lg:absolute" />`) },
        { name: 'chart.vue', source: t(`<div class="h-48" :class="{ invisible: !hasData }" />`) },
        {
          name: 'canvas.vue',
          source: t(`<div class="absolute inset-0" :class="{ invisible: !hasData }" />`),
        },
        { name: 'fixed.vue', source: t(`<span class="absolute hidden group-hover:block" />`) },
        {
          name: 'two.vue',
          source: t(`<div class="absolute"><span :class="{ invisible: x > 1 }" /></div>`),
        },
      ]),
    ).toEqual(['tip.vue:2', 'obj.vue:2', 'variant.vue:2']);
  });
});
