#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The failure lab (ADR-337): breaks real things on a test VM, one row of rows.mjs at a time, all
// together, and asks WatchLog why, through the API anyone uses. A rule ships only when its row
// passes and its near misses are never called likely. Once per release, and while building only
// the rows that changed:
//
//   node deploy/test/failures/lab.mjs list
//   node deploy/test/failures/lab.mjs run [id or platform…] [--out=results.json] [--minutes=4]
//   node deploy/test/failures/lab.mjs warm            starts what must run well first (traffic, DNS)
//   node deploy/test/failures/lab.mjs run load        a quarter of an hour later: breaks those
//   node deploy/test/failures/lab.mjs run last        what a program's last lines say (ADR-338)
//   node deploy/test/failures/lab.mjs run machine    what the machine lacks (ADR-339, machine-rows.mjs)
//   node deploy/test/failures/lab.mjs down            mends every row and removes what `run` set up
//
// Each result: broken at, seconds until the Problems page showed it and until its cause was
// named, the rule, how sure, the sentence. Misses are written as they are.
//
//   WATCHLOG_URL                               the backend (default http://127.0.0.1:4080)
//   WATCHLOG_E2E_EMAIL, WATCHLOG_E2E_PASSWORD  an account in it
//   VM                                         the Lima VM: Docker, the kind cluster "demo", and
//                                              the agents of both platforms (default watchlog-demo)
//   WATCHLOG_E2E_KUBE_CLUSTER, WATCHLOG_E2E_SERVER_CLUSTER   names or ids; default the only ones
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { headlineText } from '../../../packages/cause-words/index.js';
import { MACHINE_SETUP, MACHINE_TEARDOWN } from './machine-rows.mjs';
import { LAST_SETUP, LAST_TEARDOWN, ROWS, SETUP, TEARDOWN } from './rows.mjs';

const url = process.env.WATCHLOG_URL ?? 'http://127.0.0.1:4080';
const vm = process.env.VM ?? 'watchlog-demo';
const args = process.argv.slice(2);
const command = args.shift() ?? 'list';
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const wanted = args.filter((a) => !a.startsWith('--'));
// The machine's rows (machine-rows.mjs) run by themselves: their disks and tables are shared.
const GROUPS = ['load', 'last', 'machine'];
const load = command === 'warm' || wanted.includes('load') || wanted.includes('machine');
const group = GROUPS.find((g) => wanted.includes(g)) ?? (load ? 'load' : null);
const names = wanted.filter((w) => !GROUPS.includes(w));
const rows = ROWS.filter(
  (r) =>
    !!r.warm === load &&
    (!group || r.group === group) &&
    (names.length ? names.some((w) => w === r.on || w === r.id) : command !== 'run' || !r.alone),
);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** A script in the VM, from stdin: nothing of it is on a command line. */
function inVm(script) {
  return new Promise((resolve, reject) => {
    const p = spawn('limactl', ['shell', '--workdir', '/tmp', vm, 'bash', '-s'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) =>
      code === 0
        ? resolve(out.trim())
        : reject(new Error(`exit ${code}: ${(err || out).slice(-800)}`)),
    );
    p.stdin.end(
      `export PATH=$HOME/bin:$PATH\nkubectl() { command kubectl --context kind-demo "$@"; }\n${script}\n`,
    );
  });
}

let cookie = '';
async function api(path, body) {
  const res = await fetch(`${url}/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { cookie, origin: url, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (set.length) cookie = set.join('; ');
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

async function clusters() {
  const { body } = await api('/clusters');
  const pick = (kind, name) => {
    const all = body.clusters.filter((c) => c.kind === kind);
    const one = name ? all.find((c) => c.id === name || c.name === name) : all[0];
    if (!one || (!name && all.length > 1)) throw new Error(`name the ${kind} cluster to test`);
    return one;
  };
  return {
    kubernetes: pick('kubernetes', process.env.WATCHLOG_E2E_KUBE_CLUSTER),
    server: pick('server', process.env.WATCHLOG_E2E_SERVER_CLUSTER),
  };
}

/** Whether a problem on the page is about this row's object. */
const about = (r) => {
  const name = r.subject.split('/').at(-1);
  return (p) => p.about?.name === name || Object.values(p.labels ?? {}).includes(name);
};

async function run() {
  const login = await api('/auth/login', {
    email: process.env.WATCHLOG_E2E_EMAIL,
    password: process.env.WATCHLOG_E2E_PASSWORD,
  });
  if (login.status !== 200) throw new Error(`login: ${login.status}`);
  const at = await clusters();
  const host = await inVm('hostname');
  await inVm(SETUP);
  if (rows.some((r) => r.group === 'last')) await inVm(LAST_SETUP);
  // A few at a time: ssh in the VM refuses more sessions than ten.
  const results = [];
  const next = rows.entries();
  const breaking = async () => {
    for (const [i, r] of next) {
      const result = {
        id: r.id,
        on: r.on,
        expected: r.never && !r.rule ? { never: r.never } : { rule: r.rule, strength: r.strength },
        brokenAt: null,
        seenAfterSeconds: null,
        namedAfterSeconds: null,
        rule: null,
        strength: null,
        sentence: null,
      };
      try {
        await inVm(r.break);
        result.brokenAt = new Date().toISOString();
      } catch (e) {
        result.error = String(e.message ?? e);
      }
      results[i] = result;
    }
  };
  await Promise.all(Array.from({ length: 6 }, breaking));
  const minutes = Number(option('minutes', 4));
  const until = Date.now() + minutes * 60_000;
  const wrong = new Set();
  const since = (r) => Math.round((Date.now() - Date.parse(r.brokenAt)) / 1000);
  for (;;) {
    const lists = {};
    for (const kind of ['kubernetes', 'server']) {
      const { status, body } = await api(`/problems?cluster=${at[kind].id}&causes=0`);
      lists[kind] = status === 200 ? body.problems.items : [];
    }
    await Promise.all(
      rows.map(async (row, i) => {
        const r = results[i];
        if (!r.brokenAt) return;
        const kind = row.on === 'kubernetes' ? 'kubernetes' : 'server';
        if (r.seenAfterSeconds === null && lists[kind].some(about(row)))
          r.seenAfterSeconds = since(r);
        // Named: nothing left to learn. A near miss is watched to the end.
        if (r.namedAfterSeconds !== null && !row.never) return;
        const subject = encodeURIComponent(row.subject.replace('{host}', host));
        const { status, body } = await api(`/causes?cluster=${at[kind].id}&subject=${subject}`);
        if (status !== 200) return void (r.error = `causes: ${status} ${body?.title ?? ''}`);
        delete r.error;
        const top = body.causes[0];
        for (const c of body.causes)
          if (
            c.strength === 'likely' &&
            row.never?.includes(c.rule) &&
            since(r) >= (row.neverAfter ?? 0)
          )
            wrong.add(row.id + row.on);
        // A lead stands beside what is certain, so it needn't be first.
        const lead =
          row.strength === 'possible' && body.causes.find((c) => c.rule === row.rule)?.strength;
        const hit =
          row.rule &&
          (row.strength === 'possible'
            ? lead === 'possible'
            : top?.rule === row.rule && top.strength === row.strength);
        if (hit && top.rule !== row.rule) r.lead = row.rule;
        if (hit && r.namedAfterSeconds === null) {
          r.namedAfterSeconds = since(r);
          console.log(`named ${row.on} ${row.id} after ${r.namedAfterSeconds} s: ${row.rule}`);
        }
        if (top || r.rule === null) {
          r.rule = top?.rule ?? null;
          r.strength = top?.strength ?? null;
          r.sentence = headlineText(body.headline, { utc: true });
        }
      }),
    );
    const open = rows.filter(
      (row, i) => results[i].brokenAt && (row.never || results[i].namedAfterSeconds === null),
    );
    if (Date.now() > until || (!open.length && Date.now() > until - minutes * 60_000 + 30_000))
      break;
    await sleep(5000);
  }
  rows.forEach((row, i) => {
    results[i].passed =
      !!results[i].brokenAt &&
      !wrong.has(row.id + row.on) &&
      (!row.rule || results[i].namedAfterSeconds !== null);
  });
  const failed = results.filter((r) => !r.passed);
  for (const r of results)
    console.log(
      `${r.passed ? 'ok  ' : 'MISS'} ${r.on.padEnd(10)} ${r.id.padEnd(20)} ${`${r.rule ?? 'none'} ${r.strength ?? ''}${r.lead ? ` + ${r.lead}` : ''}`.padEnd(30)} ${String(r.namedAfterSeconds ?? '-').padStart(4)} s  ${r.sentence ?? r.error ?? ''}`,
    );
  console.log(`\n${results.length - failed.length} of ${results.length} rows pass`);
  const out = option('out', null);
  if (out)
    writeFileSync(out, `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`);
  if (!args.includes('--keep')) await inVm(rows.map((r) => r.mend).join('\n'));
  process.exitCode = failed.length ? 1 : 0;
}

if (command === 'list')
  for (const r of ROWS)
    console.log(
      `${r.on.padEnd(10)} ${r.id.padEnd(20)} ${r.rule ? `${r.rule} (${r.strength})` : `never likely: ${r.never.join(', ')}`}`,
    );
else if (command === 'warm')
  await inVm(
    [
      SETUP,
      ...(group === 'machine' ? [LAST_SETUP, MACHINE_SETUP] : []),
      ...rows.map((r) => r.warm),
    ].join('\n'),
  );
else if (command === 'run') await run();
else if (command === 'down')
  await inVm(
    `${ROWS.map((r) => r.mend).join('\n')}\n${MACHINE_TEARDOWN}\n${TEARDOWN}\n${LAST_TEARDOWN}`,
  );
else throw new Error(`unknown command ${command}: list, warm, run or down`);
