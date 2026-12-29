// SPDX-License-Identifier: AGPL-3.0-only
// What services and workloads send out (SPEC §4.20, ADR-356), as Security weighs it: Egress
// counts, and what it did while Security was learning, or on a database's first day, is normal.
import { describe, expect, it } from 'vitest';
import {
  judge,
  type Look,
  type Machine,
  type Outward,
  type Talker,
} from '../src/modules/security/evaluate.js';
import {
  ago,
  aMinuteLater,
  cluster1,
  kube,
  machine,
  NOW,
  servers,
  web1,
} from './security-looks.js';

const talker = (t: Partial<Talker> = {}): Talker => ({
  node: 'web-1',
  kind: 'service',
  name: 'app.service',
  destination: '198.51.100.0/24',
  port: 4444,
  since: ago(0.1),
  ...t,
});
const none: Outward = { rawIp: [], uploads: [], databases: [] };
const said = (look: Look) =>
  judge(look)
    .findings.filter((f) => ['raw_ip', 'large_upload', 'database_calls_out'].includes(f.code))
    .map((f) => `${f.code} ${f.level} ${f.key}`);
const check = (look: Look, code: 'raw_ip' | 'large_upload' | 'database_calls_out') =>
  judge(look).checks[code]!;

describe('what goes out', () => {
  it('says what Egress found, with its numbers, and keeps saying it', () => {
    const look = servers(
      {},
      {
        outward: {
          rawIp: [talker({ n: 60 })],
          uploads: [talker({ name: 'backup.service', destination: 'files.example', n: 7e8 })],
          databases: [talker({ name: 'redis-server.service', destination: 'paste.example' })],
        },
      },
    );
    const want = [
      'raw_ip odd web-1 service app.service 198.51.100.0/24:4444',
      'large_upload odd web-1 service backup.service files.example:4444',
      'database_calls_out odd web-1 service redis-server.service paste.example:4444',
    ];
    expect(said(look)).toEqual(want);
    expect(said(aMinuteLater(look))).toEqual(want);
    const [raw, upload] = judge(look).findings.filter((f) => f.code !== 'port_new');
    expect(raw!.facts).toMatchObject({ node: 'web-1', n: 60, destination: '198.51.100.0/24' });
    expect(upload!.facts).toMatchObject({ bytes: 7e8 });
  });

  it('nobody for two connections of its own, beside one that makes many', () => {
    const outward = (n: number, few: boolean) => ({
      ...none,
      rawIp: [talker({ n: 60 }), talker({ name: 'mailer.service', n, ...(few ? { few } : {}) })],
    });
    const look = servers({}, { outward: outward(2, true) });
    expect(said(look)).toEqual(['raw_ip odd web-1 service app.service 198.51.100.0/24:4444']);
    // Once it had enough it stays, as long as Egress lists it.
    const both = [
      'raw_ip odd web-1 service app.service 198.51.100.0/24:4444',
      'raw_ip odd web-1 service mailer.service 198.51.100.0/24:4444',
    ];
    const enough = { ...aMinuteLater(look), outward: outward(7, false) };
    expect(said(enough)).toEqual(both);
    expect(said({ ...aMinuteLater(enough), outward: outward(2, true) })).toEqual(both);
  });

  it('nothing that it always did', () => {
    const outward = { ...none, rawIp: [talker()], databases: [talker({ name: 'mysql.service' })] };
    // A fleet that is learning, and one new server in an old fleet.
    const learning = servers({}, { outward, programsAt: ago(3) }, { programsAt: ago(3) });
    expect(said(learning)).toEqual([]);
    const young = servers({}, { outward }, { programsAt: ago(3) });
    expect(said(young)).toEqual([]);
    expect(check(young, 'raw_ip')).toMatchObject({ state: 'learning' });
    // What was learned stays known when the learning is over.
    const later = { ...aMinuteLater(young), now: new Date(NOW.getTime() + 5 * 86_400_000) };
    expect(said(later)).toEqual([]);
  });

  it('a database that never called anybody, but not what a new one fetches', () => {
    const db = { kind: 'StatefulSet', namespace: 'shop', node: undefined };
    const look = kube(cluster1, {
      outward: {
        ...none,
        databases: [
          talker({ ...db, name: 'orders-db', destination: 'paste.example' }),
          talker({ ...db, name: 'search', destination: 'plugins.example', made: ago(0.2) }),
        ],
      },
    });
    const want = ['database_calls_out odd StatefulSet shop orders-db paste.example:4444'];
    expect(said(look)).toEqual(want);
    // Tomorrow the new one is as old as the other: what it fetched is known by then.
    const next = aMinuteLater(look);
    const [first, second] = look.outward.databases;
    next.outward = { ...none, databases: [first!, { ...second!, made: undefined }] };
    expect(said(next)).toEqual(want);
  });

  it('nothing of the cluster’s own machinery or of WatchLog', () => {
    const rawIp = [
      talker({ kind: 'DaemonSet', namespace: 'kube-system', node: undefined, name: 'cni' }),
    ];
    expect(said(kube(cluster1, { outward: { ...none, rawIp } }))).toEqual([]);
    const own = [talker({ kind: 'container', name: 'watchlog-agent' })];
    expect(said(servers({}, { outward: { ...none, rawIp: own } }))).toEqual([]);
  });

  it('says where it can’t look, and why', () => {
    const on = (m: Partial<Machine>, outward: Partial<Outward> = {}) =>
      servers({}, { machines: [machine(web1, m)], outward: { ...none, ...outward } });
    expect(check(on({ flows: 'none' }), 'raw_ip').blind).toEqual([
      { why: 'no-ebpf', nodes: ['web-1'] },
    ]);
    // An old kernel counts connections, not bytes.
    const old = on({ flows: 'no-bytes' });
    expect(check(old, 'raw_ip').state).toBe('fine');
    expect(check(old, 'large_upload').blind).toEqual([{ why: 'kernel', nodes: ['web-1'] }]);
    const off = on({}, { rawIp: 'off', uploads: 'off' });
    for (const code of ['raw_ip', 'large_upload'] as const)
      expect(JSON.stringify(check(off, code).blind), code).toContain('rule-off');
    expect(check(off, 'database_calls_out').state).toBe('fine');
  });
});
