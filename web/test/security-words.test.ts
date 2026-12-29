// SPDX-License-Identifier: AGPL-3.0-only
// The Security sentences (packages/security-words) say the same in the dashboard, which renders
// them with vue-i18n, as in messages and MCP, which use renderTemplate: every template with every
// count, and every finding's title, line and steps.
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '@watchlog/cause-words';
import {
  checkName,
  checksOf,
  rowsOf,
  sayLine,
  sayPhrase,
  SECURITY_WORDS,
  templateOf,
} from '@watchlog/security-words';
import { samples } from '../../packages/security-words/test/samples.js';
import { createAppI18n, typeset } from '@/i18n';
import { momentWords, speaker } from '@/lib/security';
import { dayWords } from '@/lib/problem-words';

const NOW = Date.UTC(2026, 11, 28, 15);
const t = createAppI18n().global.t as (k: string, v: object, n: number) => string;
const s = speaker(t, NOW);
const dates = {
  at: (iso: string) => momentWords(iso, NOW),
  date: (iso: string) => dayWords(iso, NOW),
};
/** As the page prints it, also after a sample's "<machine>". */
const printed = (text: string) => typeset(text).replace(/>'(?=s\b)/g, '>’');
const render = (key: string, values: Record<string, unknown>) =>
  renderTemplate(templateOf(key)!, values as Record<string, string | number>);

describe('the same sentences in the dashboard and in messages', () => {
  const keys = Object.entries(SECURITY_WORDS).flatMap(([section, words]) =>
    Object.keys(words as object).map((k) => `${section}.${k}`),
  );
  it.each([1, 2, 5])('every template, with %d of what it counts', (n) => {
    for (const key of keys) {
      const names = [...templateOf(key)!.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
      const values = Object.fromEntries(names.map((x) => [x, x === 'n' ? n : `<${x}>`]));
      expect(s.say({ key, values: { ...values, n } }), key).toBe(
        printed(render(key, { ...values, n })),
      );
    }
  });

  it.each(['servers', 'kubernetes'] as const)('every finding on %s', (side) => {
    const one = samples(side, 'web-1');
    const two = samples(side, 'web-2');
    for (const set of [...one.map((f) => [f]), one, [...one, ...two]])
      for (const r of rowsOf(set, { side, machines: 3 })) {
        expect(s.say(r.title)).toBe(typeset(sayPhrase(r.title, render, dates)));
        expect(s.line(r.line)).toBe(typeset(sayLine(r.line, render, dates)));
        for (const f of r.fixes) {
          expect(s.say(f.place)).toBe(typeset(sayPhrase(f.place, render, dates)));
          for (const x of f.steps)
            expect(s.say(x.text)).toBe(typeset(sayPhrase(x.text, render, dates)));
        }
      }
    for (const code of checksOf(side))
      expect(s.say(checkName(code, side))).toBe(
        typeset(sayPhrase(checkName(code, side), render, dates)),
      );
  });
});
