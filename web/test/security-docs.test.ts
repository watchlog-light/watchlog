// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
// docs/site/security-checks.md is where the Security page sends its readers ("What each check
// means"): it has one heading for every check, by the check's own name, and no other.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '@watchlog/cause-words';
import { checkName, checksOf, sayPhrase, templateOf } from '@watchlog/security-words';
import { describe, expect, it } from 'vitest';

const doc = readFileSync(
  fileURLToPath(new URL('../../docs/site/security-checks.md', import.meta.url)),
  'utf8',
);
const render = (key: string, values: Record<string, unknown>) =>
  renderTemplate(templateOf(key)!, values as Record<string, string | number>);
const dates = { at: String, date: String };

describe('the docs page of the Security checks', () => {
  it('has a heading for every check, by its name, and for nothing else', () => {
    const headings = [...doc.matchAll(/^### (.+)$/gm)].map((m) => m[1]!);
    const names = (['servers', 'kubernetes'] as const).flatMap((side) =>
      checksOf(side).map((code) =>
        // One heading for both sides: a server and a node are both a machine.
        sayPhrase(checkName(code, side), render, dates).replace(
          /(\btheir|\bwith the) (?:server|node)/,
          '$1 machine',
        ),
      ),
    );
    expect([...headings].sort()).toEqual([...new Set(names)].sort());
  });
});
