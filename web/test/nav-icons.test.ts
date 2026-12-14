// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment node
// The scope's icons (1.15.0): Vitals' cell and Everything's house mean one thing each, so
// nothing else in the app uses them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('the scope icons', () => {
  it("Vitals' cell and Everything's house are used by nothing else in the app", () => {
    const SRC = fileURLToPath(new URL('../src', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
      );
    const using = (re: RegExp) =>
      files(SRC)
        .filter((f) => /\.(vue|ts)$/.test(f) && re.test(readFileSync(f, 'utf8')))
        .map((f) => f.slice(SRC.length + 1))
        .sort();
    expect(using(/\bVitalsIcon\b/)).toEqual([
      'components/layout/AppSidebar.vue',
      'components/layout/navIcons.ts',
    ]);
    expect(using(/\bEverythingIcon\b/)).toEqual([
      'components/layout/AppTopBar.vue',
      'components/layout/ClusterSwitcher.vue',
      'components/layout/navIcons.ts',
    ]);
    // Lucide's house appears only as Everything's icon.
    expect(
      using(
        /\b(House|HouseIcon|Home|HomeIcon|LucideHouse)\b[^'\n]*from '@lucide\/vue'|import\s*\{[^}]*\b(House|Home)\b[^}]*\}\s*from '@lucide\/vue'/,
      ),
    ).toEqual(['components/layout/navIcons.ts']);
  });
});
