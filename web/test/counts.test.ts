// SPDX-License-Identifier: AGPL-3.0-only
// Singular and plural (1.26.3): one helper for the dashboard and the messages. A noun follows
// the number right before it, so a sentence with two counts reads right, whoever renders it.
import { counted, counts, renderTemplate } from '@watchlog/cause-words';
import { describe, expect, it } from 'vitest';
import { createAppI18n, en } from '@/i18n';

describe('a count and its noun', () => {
  it.each([
    ['1 [[session waits/sessions wait]] on it', '1 session waits on it'],
    ['0 of 3 [[worker/workers]] busy', '0 of 3 workers busy'],
    ['1 of 1 [[worker/workers]] busy', '1 of 1 worker busy'],
    ['2 [[row/rows]], 1 [[index/indexes]]', '2 rows, 1 index'],
    ['11 [[pool/pools]]', '11 pools'],
    ['1,001 [[key/keys]]', '1,001 keys'],
    ['1.5 [[call/calls]] a second', '1.5 calls a second'],
    ['mysql-1 has 0 [[client/clients]]', 'mysql-1 has 0 clients'],
    ['no [[server/servers]]', 'no servers'],
  ])('%s', (text, out) => expect(counts(text)).toBe(out));
  it('is written the same way by the messages', () => {
    expect(counted(1, 'session')).toBe('1 session');
    expect(counted(0, 'session')).toBe('0 sessions');
    expect(counted(1, 'index', 'indexes')).toBe('1 index');
    expect(renderTemplate('{n} [[session/sessions]] of {name}', { n: 1, name: 'api' })).toBe(
      '1 session of api',
    );
  });
  it('is what the dashboard shows, with no plural to pass', () => {
    const { t } = createAppI18n().global as unknown as {
      t: (k: string, v?: Record<string, unknown>) => string;
    };
    const C = 'integrations.php-fpm.page';
    expect(t(`${C}.causes.children.text`, { n: 1, of: 3 })).toBe('Reached 1 time; the limit is 3.');
    expect(t(`${C}.causes.children.textNoLimit`, { n: 2 })).toBe('Reached 2 times.');
    expect(t(`${C}.hero.healthyLine`, { busy: 0, of: 3 })).toBe(
      '0 of 3 workers busy, none waiting.',
    );
    expect(t('integrations.kafka.panels.quorumNote', { leader: 1, voters: 1 })).toBe(
      'KRaft quorum: leader 1, 1 voter',
    );
    expect(t('integrations.mongodb.page.cards.unused', { n: 1, size: '4 KiB' })).toBe(
      '1 unused index · 4 KiB',
    );
  });
});

describe('the texts with counts', () => {
  /** Nouns a count stands before; one written only as a plural reads "1 sessions". */
  const RAW =
    /\{(?:n|count|busy|of|conns|members|voters|groups|queues|consumers|connections|ready|desired|total|days|lag|times|slots|replicas)\} (?:(?:slow|open|unused|ready|dead-letter|replication|voting) )*(?:sessions|connections|times|pools|workers|voters|indexes|requests|queues|messages|consumers|groups|partitions|members|replicas|keys|clients|servers|upstreams|services|statements|tables|rows|brokers|entries|slots|deadlocks|retries|certificates|documents|days)\b/;
  const texts: [string, string][] = [];
  const walk = (o: unknown, path: string) => {
    if (typeof o === 'string') texts.push([path, o]);
    else for (const [k, v] of Object.entries(o as object)) walk(v, path ? `${path}.${k}` : k);
  };
  for (const part of ['integrations', 'appPage', 'applications', 'causes', 'problems', 'alerts'])
    walk((en as unknown as Record<string, unknown>)[part], part);

  it('have both forms, on the application pages, in alerts and in causes', () => {
    expect(texts.length).toBeGreaterThan(2_000);
    const raw = texts
      .filter(([, s]) => !s.includes('|') && RAW.test(s))
      .map(([k, s]) => `${k}: ${s}`);
    expect(raw).toEqual([]);
  });
  it('never leave a pair unresolved', () => {
    const { t } = createAppI18n().global as unknown as { t: (k: string) => string };
    for (const [k, s] of texts) if (s.includes('[[')) expect(t(k), k).not.toContain('[[');
  });
});
