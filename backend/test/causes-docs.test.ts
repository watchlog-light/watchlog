// SPDX-License-Identifier: AGPL-3.0-only
// The docs' table of rules says what the catalog holds (ADR-337): every rule once, in both
// directions, and "Kubernetes only" exactly where a rule has no Servers form.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOG } from '../src/modules/causes/catalog.js';
import { RULES } from '../src/modules/causes/rules.js';

const doc = readFileSync(new URL('../../docs/site/probable-cause.md', import.meta.url), 'utf8');
const rows = [...doc.matchAll(/^\| \*\*[^|]+\*\* \(`([a-z_]+)`\) *\|([^|]+)\|([^|]+)\|$/gm)].map(
  ([, code, kubernetes, servers]) => ({
    code: code!,
    serversOnly: kubernetes!.includes('Servers only'),
    kubernetesOnly: servers!.includes('Kubernetes only'),
  }),
);

describe('the rules in docs/site/probable-cause.md', () => {
  it('has every rule of the catalog, once', () => {
    expect(rows.map((r) => r.code).sort()).toEqual([...CATALOG].sort());
  });

  it('says which rules have no form on servers', () => {
    const only = RULES.filter((r) => !r.platforms.includes('server')).map((r) => r.code);
    expect(new Set(rows.filter((r) => r.kubernetesOnly).map((r) => r.code))).toEqual(new Set(only));
  });

  it('says which rules have no form on Kubernetes', () => {
    const only = RULES.filter((r) => !r.platforms.includes('kubernetes')).map((r) => r.code);
    expect(new Set(rows.filter((r) => r.serversOnly).map((r) => r.code))).toEqual(new Set(only));
  });

  it('gives their number', () => {
    expect(doc).toContain(`the ${CATALOG.length} rules it uses`);
  });
});
