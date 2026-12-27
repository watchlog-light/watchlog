// SPDX-License-Identifier: AGPL-3.0-only
// Where to look when no cause is proven (ADR-338): each row's words, "none" only where WatchLog
// could look, and the last error line: read once per alert, an older answer never shown.
import type { Causes } from '@watchlog/api-types';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { useLastError } from '@/composables/useLastError';
import { createAppI18n } from '@/i18n';
import { leadRows } from '@/lib/problem-leads';
import type { Speak } from '@/lib/problem-words';

const i18n = createAppI18n().global;
const s = { t: i18n.t, has: i18n.te } as unknown as Speak;
const NOW = new Date(2026, 11, 27, 12, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
type Around = NonNullable<Causes['around']>;
const around = (over: Partial<Around> = {}): Pick<Causes, 'around' | 'symptomSince'> => ({
  symptomSince: ago(10),
  around: { broke: [], change: null, hours: 6, ...over } as Around,
});
const broke = (title: string, at: string) => ({
  alertId: title,
  title,
  name: title,
  rule: 'r',
  at,
});
const says = (a: Pick<Causes, 'around' | 'symptomSince'>, line?: string | null) =>
  leadRows(s, a, line, NOW).map((r) => `${r.kind}: ${r.say}`);

afterEach(() => vi.unstubAllGlobals());

describe('the three rows', () => {
  it('says "none" for what it looked at, and nothing for what it could not', () => {
    expect(says(around(), null)).toEqual([
      expect.stringMatching(/^error: ./),
      expect.stringMatching(/^broke: ./),
      'change: None seen in the last 6 hours',
    ]);
    // No log to read: no row about one.
    expect(leadRows(s, around(), undefined, NOW).map((r) => r.kind)).toEqual(['broke', 'change']);
    // Not looked up: no row, never "none".
    expect(
      leadRows(s, around({ broke: null, change: undefined }), 'x', NOW).map((r) => r.kind),
    ).toEqual(['error']);
    // An older backend sends nothing of this.
    expect(leadRows(s, { symptomSince: ago(10) }, 'x', NOW)).toEqual([]);
  });

  it('puts each time against the moment the problem began', () => {
    const [row] = says(
      around({
        broke: [broke('redis is down', ago(11)), broke('api is slow', ago(8)), broke('x', ago(10))],
        change: undefined,
      }),
    );
    expect(row).toBe(
      'broke: redis is down, at 11:49, 1 minute before; api is slow, at 11:52, 2 minutes after; x, at 11:50, in the same minute',
    );
  });

  it('shows what the program wrote as it is, never as words of the page', () => {
    const line = 'Error: {name} <b>x</b> @:problems.card.none | y';
    expect(leadRows(s, around(), line, NOW)[0]).toMatchObject({ say: line, mono: true });
  });
});

describe('the last error line', () => {
  it('is read once per alert; a slow older answer is dropped', async () => {
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const paths: string[] = [];
    vi.stubGlobal('fetch', async (path: string) => {
      paths.push(String(path));
      if (paths.length === 1) await slow;
      const line = String(path).includes('/a1/') ? 'old' : 'new';
      return new Response(JSON.stringify({ line, readAt: ago(0) }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const id = ref<string | null>('a1');
    const scope = effectScope();
    const { line, done } = scope.run(() => useLastError(() => id.value))!;
    await flushPromises();
    expect([line.value, done.value]).toEqual([null, false]);
    id.value = 'a2';
    await flushPromises();
    release();
    await flushPromises();
    expect([line.value, done.value]).toEqual(['new', true]);
    id.value = null;
    await flushPromises();
    expect([line.value, done.value]).toEqual([null, true]);
    expect(paths).toEqual(['/api/v1/alerts/a1/last-error', '/api/v1/alerts/a2/last-error']);
    scope.stop();
  });
});
