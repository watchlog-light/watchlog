// SPDX-License-Identifier: AGPL-3.0-only
// The log patterns (ADR-338) on what real programs wrote before they stopped, recorded by
// deploy/test/failures/record-logs.mjs with what each must be recognised as (null: nothing).
import { readdirSync, readFileSync } from 'node:fs';
import { lastErrorLine } from '@watchlog/cause-words';
import { describe, expect, it } from 'vitest';
import {
  type Line,
  LOG_CODES,
  type LogFacts,
  pathFact,
  readEnd,
} from '../src/modules/causes/log-lines.js';

interface Run {
  case: string;
  expect: { code: string; facts: LogFacts; last?: boolean } | null;
  exitCode: number;
  finishedAt: string;
  lines: Line[];
}
const dir = new URL('./fixtures/log-lines/', import.meta.url);
const programs = readdirSync(dir).map((f) => ({
  program: f.replace('.json', ''),
  runs: (JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { runs: Run[] }).runs,
}));

describe.each(programs)('$program', ({ runs }) => {
  it.each(runs.map((r) => [r.case, r] as const))('%s', (_, r) => {
    const want = r.expect && { last: true, ...r.expect };
    expect(readEnd(r.lines, r.finishedAt)).toEqual(want);
  });
});

/** A recorded run by its program and case. */
function run(program: string, id: string): Run {
  return structuredClone(
    programs.find((p) => p.program === program)!.runs.find((r) => r.case === id)!,
  );
}
const later = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString();

describe('a line is proof only at the end of its run', () => {
  const r = run('go', 'port');

  it('is no proof when the process went on for longer than a few seconds', () => {
    expect(readEnd(r.lines, later(r.finishedAt, 9))?.last).toBe(true);
    expect(readEnd(r.lines, later(r.finishedAt, 60))?.last).toBe(false);
  });
  it('is no proof without the time of the line or of the end', () => {
    expect(readEnd(r.lines, null)?.last).toBe(false);
    expect(
      readEnd(
        r.lines.map((l) => ({ ...l, ts: null })),
        r.finishedAt,
      )?.last,
    ).toBe(false);
  });
  it('is no proof when the program said something else after it', () => {
    const lines = [...r.lines, { ts: r.finishedAt, text: 'serving the old release instead' }];
    expect(readEnd(lines, r.finishedAt)).toMatchObject({ code: 'port_in_use', last: false });
  });
  it('is nothing when another error came after it', () => {
    const lines = [...r.lines, ...run('python', 'plain').lines.map((l) => ({ ...l, ts: null }))];
    expect(readEnd(lines, r.finishedAt)).toBeNull();
  });
  it('reads the run that ended, not the one after it', () => {
    const next = run('go', 'file').lines.map((l) => ({ ...l, ts: later(r.finishedAt, 30) }));
    expect(readEnd([...r.lines, ...next], r.finishedAt)).toMatchObject({
      code: 'port_in_use',
      last: true,
    });
  });
});

describe('only the allow-list leaves a line', () => {
  const ALLOWED = new Set([
    ...['port', 'path', 'line', 'name', 'host', 'table', 'column', 'database', 'module'],
    ...['app', 'why', 'heap', 'limitBytes', 'readOnly'],
  ]);
  it.each(programs.flatMap((p) => p.runs.map((r) => [`${p.program}/${r.case}`, r] as const)))(
    '%s',
    (_, r) => {
      const f = readEnd(r.lines, r.finishedAt);
      if (!f) return;
      expect(LOG_CODES).toContain(f.code);
      for (const [k, v] of Object.entries(f.facts)) {
        expect(ALLOWED).toContain(k);
        // Short, and never a sentence.
        expect(String(v)).toMatch(/^[\w@./:$+-]{1,120}$/);
      }
    },
  );
  it('leaves out a path that may hold a token, and what is no name', () => {
    const at = '2026-12-27T10:00:00.000Z';
    const said = (text: string) => readEnd([{ ts: at, text }], at)?.facts;
    expect(said('open /run/k/9f86d081884c7d659a2feaa0c55ad015: permission denied')).toEqual({});
    expect(said('cannot open: open /srv/data/out.txt: permission denied')).toEqual({
      path: '/srv/data/out.txt',
    });
    expect(said('relation "a b; drop" does not exist')).toEqual({});
  });
});

describe('the line shown is the one the pattern read', () => {
  it.each(programs.flatMap((p) => p.runs.map((r) => [`${p.program}/${r.case}`, r] as const)))(
    '%s',
    (_, r) => {
      expect(lastErrorLine(r.lines)).toMatch(/^\S.{3,159}$/);
    },
  );
});

it("the demo's importer: the path comes from the line just before", () => {
  const lines = [
    { ts: '2026-12-27T12:22:32.340259430Z', text: 'reading /etc/importer/config.yaml' },
    { ts: '2026-12-27T12:22:37.341173144Z', text: 'config not found' },
  ];
  expect(readEnd(lines, '2026-12-27T12:22:37Z')).toEqual({
    code: 'file_missing',
    facts: { path: '/etc/importer/config.yaml' },
    last: true,
  });
});

it("what the kubelet says in place of a log is no program's last error", () => {
  const text =
    'unable to retrieve container logs for containerd://90d1626bede7795aa34ce331d8a4d5ee';
  expect(lastErrorLine([{ text }])).toBeNull();
  expect(readEnd([{ ts: null, text }], '2026-12-27T12:22:37Z')).toBeNull();
});

describe("a path in somebody's home directory is kept without their name (ADR-345)", () => {
  it.each([
    ['/home/jane/app/run.sh', '/home/***/app/run.sh'],
    ['/home/jane.doe', '/home/***'],
    ['/Users/jane/shop/app.js', '/Users/***/shop/app.js'],
    ['/data/home/jane/x', '/data/home/***/x'],
    ['/var/home/jane/x', '/var/home/***/x'],
    ['/home/jane@corp.example/x', '/home/***/x'],
    // Nobody's name.
    ['/home', '/home'],
    ['/root/app.js', '/root/app.js'],
    ['/var/lib/app/home/index.js', '/var/lib/app/home/index.js'],
    ['/srv/homepage/index.html', '/srv/homepage/index.html'],
  ])('%s', (path, kept) => {
    expect(pathFact(path)).toBe(kept);
  });

  const end = (text: string) =>
    readEnd([{ ts: '2026-12-28T08:00:00Z', text }] as Line[], '2026-12-28T08:00:01Z');

  it('in the facts of a line, whichever way it names the file', () => {
    for (const line of [
      "Error: ENOENT: no such file or directory, open '/home/jane/app/config.json'",
      "Error: Cannot find module '/home/jane/app/config.json'",
      "PermissionError: [Errno 13] Permission denied: '/home/jane/app/config.json'",
    ]) {
      const seen = end(line);
      expect(seen, line).not.toBeNull();
      expect(JSON.stringify(seen), line).toContain('/home/***/app/config.json');
      expect(JSON.stringify(seen), line).not.toContain('jane');
    }
  });
});
