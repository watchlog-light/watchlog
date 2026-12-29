#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The Security lab (SPEC §4.20): does the insecure thing on throwaway machines, next to an
// ordinary twin of it, asks WatchLog through the API the page uses, follows the page's own steps
// and waits until the finding is gone (security-rows.mjs has the rows). Once per release, and
// while building only the rows that changed:
//
//   node deploy/test/failures/security-lab.mjs list
//   node deploy/test/failures/security-lab.mjs prepare              what the rows need, once
//   node deploy/test/failures/security-lab.mjs run [check, side or machine…] [--out=folder]
//   node deploy/test/failures/security-lab.mjs run day              only the ordinary day
//   node deploy/test/failures/security-lab.mjs attack [servers|kubernetes] [--out=folder]
//   node deploy/test/failures/security-lab.mjs down                 puts every row back
//   node deploy/test/failures/security-lab.mjs relay | psql …       the lab's own Tor relay
//
// The folder gets results.json and table.md after each row; a later run of some rows replaces
// those there. A kernel or a package with a hole comes with the machine's image: once its row has
// updated it, the row needs a new machine.
//
// Four Lima VMs of your own, nothing on them that matters: rows restart them, open them and turn
// their firewalls off.
//   ubuntu   24.04 with Docker, and Redis (with a password), MariaDB and PostgreSQL from their packages
//   debian   12, with ufw on          rocky   9, with firewalld on
//   node     Ubuntu 24.04 with k3s and the agent's chart
// The first three report to a Server fleet, `node` to a Kubernetes cluster (and, as a second
// agent, to the fleet if you like). The backend runs with WATCHLOG_SECURITY_LEARNING_DAYS=0, and
// `run` comes at least ten minutes after `prepare`: those minutes are what counts as known. It
// begins only when nothing learns any more, because until then nothing is new.
//
// Nobody's address outside is used, so the two rows about Tor need a relay of the lab's own in the
// backend's list: `relay` prints the SQL that puts it there. Run it once on the lab's database,
// then start the backend and the agents again; without it (LAB_RELAY unset) these rows are left out.
//
//   WATCHLOG_URL                               the backend (default http://127.0.0.1:4080)
//   WATCHLOG_E2E_EMAIL, WATCHLOG_E2E_PASSWORD  an account in it
//   WATCHLOG_E2E_SERVER_CLUSTER, WATCHLOG_E2E_KUBE_CLUSTER   names or ids
//   LAB_RELAY=1                                the lab's relay is in the list
//   LAB_VMS   ubuntu=wl-sec,debian=wl-sec-debian,rocky=wl-sec-rocky,node=wl-sec-node (default)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { renderTemplate } from '../../../packages/cause-words/index.js';
import {
  rowsOf,
  sayLine,
  sayPhrase,
  stepsOf,
  storyOf,
  templateOf,
} from '../../../packages/security-words/index.js';
import { ATTACKS } from './security-attacks.mjs';
import { ORDINARY, PREPARE, PUBLIC_CARD, ROWS } from './security-rows.mjs';
import { INSIDE_GONE, INSIDE_READY, RELAY } from './security-rows-inside.mjs';
import { PEOPLE_READY, PLANTED } from './security-rows-people.mjs';

const url = process.env.WATCHLOG_URL ?? 'http://127.0.0.1:4080';
const VMS = Object.fromEntries(
  (process.env.LAB_VMS ?? 'ubuntu=wl-sec,debian=wl-sec-debian,rocky=wl-sec-rocky,node=wl-sec-node')
    .split(',')
    .map((pair) => pair.split('=')),
);
const args = process.argv.slice(2);
const command = args.shift() ?? 'list';
const out = args.find((a) => a.startsWith('--out='))?.slice(6);
const onlyDay = args.includes('day');
const wanted = args.filter((a) => !a.startsWith('--') && a !== 'day');
/** "servers redis_open kafka_es_open": these two checks, on servers. */
const KEYS = ['check', 'side', 'vm'];
const unknown = wanted.filter((w) => !ROWS.some((r) => KEYS.some((k) => r[k] === w)));
if (unknown.length) throw new Error(`no such check, side or machine: ${unknown.join(', ')}`);
const rows = ROWS.filter(
  (r) =>
    !onlyDay &&
    (r.needs !== 'relay' || process.env.LAB_RELAY) &&
    KEYS.every((k) => {
      const its = wanted.filter((w) => ROWS.some((x) => x[k] === w));
      return !its.length || its.includes(r[k]);
    }),
);
/** Longer than this and it counts as missed: an agent looks each minute, the worker judges each minute. */
const PATIENCE_MS = 4 * 60_000;
/** Two looks and two rounds of the worker: what isn't there by then, isn't found. */
const TWO_LOOKS_MS = 130_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const seconds = (from) => Math.round((Date.now() - from) / 1000);

// ---- the machines ---------------------------------------------------------------------------

function run(program, params, input, limitMs = 280_000) {
  return new Promise((resolve) => {
    const p = spawn(program, params, { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => p.kill('SIGKILL'), limitMs);
    let text = '';
    p.stdout.on('data', (d) => (text += d));
    p.stderr.on('data', (d) => (text += d));
    p.stdin.on('error', () => {});
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, text: text.trim() });
    });
    p.stdin.end(input);
  });
}

// ssh in a VM refuses more than ten sessions at a time.
const busy = {};
async function inVm(vm, as, script, limitMs) {
  while ((busy[vm] ?? 0) >= 7) await sleep(200);
  busy[vm] = (busy[vm] ?? 0) + 1;
  try {
    return await run(
      'limactl',
      ['shell', '--workdir', '/tmp', VMS[vm], ...as, 'bash', '-s'],
      `${script}\n`,
      limitMs,
    );
  } finally {
    busy[vm]--;
  }
}
const KUBECONFIG = 'export KUBECONFIG=/opt/lab/kubeconfig\n';
/** One row restarts the cluster while others change it: they wait until it answers. */
const READY =
  'for i in $(seq 60); do kubectl get --raw /readyz >/dev/null 2>&1 && break; sleep 1; done\n';
/** The lab's own work, as root. */
async function asRoot(vm, script) {
  const ready = vm === 'node' && /kubectl/.test(script) ? READY : '';
  const r = await inVm(vm, ['sudo'], `${KUBECONFIG}${ready}set -e\n${script}`);
  if (r.code !== 0) throw new Error(`${vm}: exit ${r.code}: ${r.text.slice(-600)}`);
  return r.text;
}
/** A command of the page, as the person who pastes it: not root, and it answers "y" when asked. */
const asPerson = (vm, cmd, limitMs) =>
  inVm(vm, [], `${KUBECONFIG}cd ~\nyes 2>/dev/null | {\n${cmd}\n}`, limitMs);

const BOOT_ID = 'cat /proc/sys/kernel/random/boot_id';
/** Until the machine has restarted and answers; a node until its API does too. */
async function backAgain(vm, bootBefore) {
  const until = Date.now() + PATIENCE_MS;
  while (Date.now() < until) {
    await sleep(3000);
    const r = await run(
      'limactl',
      ['shell', '--workdir', '/tmp', VMS[vm], 'cat', '/proc/sys/kernel/random/boot_id'],
      '',
      10_000,
    );
    if (r.code !== 0 || r.text === bootBefore || !/^[0-9a-f-]{36}$/.test(r.text)) continue;
    if (vm !== 'node') return;
    const k = await inVm(vm, [], `${KUBECONFIG}kubectl get nodes`, 15_000);
    if (k.code === 0) return;
  }
  throw new Error(`${vm} didn't come back`);
}

// ---- WatchLog -------------------------------------------------------------------------------

let cookie = '';
async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: {
      cookie,
      origin: process.env.WATCHLOG_ORIGIN ?? url,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (set.length) cookie = set.join('; ');
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

const cluster = {};
const nodeOf = {};
async function start() {
  const login = await api('/auth/login', {
    email: process.env.WATCHLOG_E2E_EMAIL,
    password: process.env.WATCHLOG_E2E_PASSWORD,
  });
  if (login.status !== 200) throw new Error(`login: ${login.status}`);
  const all = (await api('/clusters')).body.clusters;
  for (const [side, kind, name] of [
    ['servers', 'server', process.env.WATCHLOG_E2E_SERVER_CLUSTER],
    ['kubernetes', 'kubernetes', process.env.WATCHLOG_E2E_KUBE_CLUSTER],
  ]) {
    const its = all.filter((c) => c.kind === kind);
    const one = name ? its.find((c) => c.id === name || c.name === name) : its[0];
    if (!one || (!name && its.length > 1)) throw new Error(`name the ${kind} cluster to test`);
    cluster[side] = one.id;
  }
  for (const vm of Object.keys(VMS)) nodeOf[vm] = (await inVm(vm, [], 'hostname')).text;
}

/** One answer for every row that asks at the same moment. */
const answers = {};
async function ask(side) {
  const last = answers[side];
  if (last && Date.now() - last.at < 2500) return last.answer;
  const answer = api(`/security?cluster=${cluster[side]}`).then((r) => {
    if (r.status !== 200) throw new Error(`security: ${r.status}`);
    return r.body;
  });
  answers[side] = { at: Date.now(), answer };
  return answer;
}

/** "Raw IP egress" waits 25 minutes before it says anything; the lab's waits one. */
async function patience(seconds) {
  const { rules } = (await api('/alert-rules')).body;
  const rule = rules.find((r) => [r.ruleKey, r.defaultKey].includes('egress.raw_ip'));
  const was = rule.forSeconds;
  if (was !== seconds) await api(`/alert-rules/${rule.id}`, { forSeconds: seconds }, 'PATCH');
  return was;
}

const isLane = (facts) => (lane) =>
  Object.entries(facts).every(([k, v]) => (Array.isArray(v) ? v.includes(lane[k]) : lane[k] === v));
/** A finding of the row's check with these facts; `node` is one of the lab's names. */
const has = (facts) => (f) => [facts].flat().some((one) => same(one, f));
const same = (facts, f) =>
  Object.entries(facts).every(([k, v]) =>
    Array.isArray(v)
      ? v.every((x) => f.facts[k]?.includes(x))
      : v === true
        ? !!f.facts[k]
        : f.facts[k] === (k === 'node' ? (nodeOf[v] ?? v) : v),
  );
async function finding(row, facts) {
  const { findings } = await ask(row.side);
  return findings.filter((f) => f.code === row.check || f.code === row.or).find(has(facts)) ?? null;
}
/** What was said of the twin although it is ordinary; null when nothing was. */
async function loud(row) {
  if (row.quiet) return finding(row, row.quiet);
  if (!row.quietAll) return null;
  const { findings } = await ask(row.side);
  return findings.filter((f) => f.level !== 'fix').find(has(row.quietAll)) ?? null;
}
async function until(what, patience = PATIENCE_MS) {
  const from = Date.now();
  while (Date.now() - from < patience) {
    const got = await what().catch(() => null);
    if (got) return got;
    await sleep(3000);
  }
  return null;
}

const dates = { at: (iso) => iso.slice(0, 16).replace('T', ' '), date: (iso) => iso.slice(0, 10) };
const render = (key, values) => renderTemplate(templateOf(key), values);
/** What the page says for this one finding. */
async function said(f, side) {
  const [row] = rowsOf([f], { side, machines: (await ask(side)).machines.length });
  return `${sayPhrase(row.title, render, dates)}: ${sayLine(row.line, render, dates)}`;
}

// ---- one row --------------------------------------------------------------------------------

/** Follows the page's steps, in their order; what each command did. */
async function follow(row, f) {
  const did = [];
  const steps = stepsOf(f, row.side);
  let worded = !row.words;
  for (const [i, step] of steps.entries()) {
    if (step.cmd && (!row.only || row.only.includes(i))) {
      let r;
      if (step.where === 'own') {
        // From this computer, through the way Lima gives; the page writes the server's name.
        const config = `${homedir()}/.lima/${VMS[row.vm]}/ssh.config`;
        const port = f.facts.port;
        r = await run(
          'bash',
          [
            '-c',
            `${step.cmd.replace(/^ssh /, `ssh -F '${config}' -o ControlPath=none -N `)} & p=$!; sleep 3; curl -s -o /dev/null -w 'the page answers: %{http_code}' http://127.0.0.1:${port}/; kill $p`,
          ],
          '',
          20_000,
        );
        r.code = /: 200$/.test(r.text) ? 0 : 1;
      } else if (/port-forward/.test(step.cmd)) {
        r = await asPerson(row.vm, `timeout 5 bash -c ${JSON.stringify(step.cmd)}`, 20_000);
        r.code = 0;
      } else {
        const boot = /reboot/.test(step.cmd) ? await inVm(row.vm, [], BOOT_ID) : null;
        r = await asPerson(row.vm, `${/^kubectl/.test(step.cmd) ? READY : ''}${step.cmd}`);
        if (boot) {
          await backAgain(row.vm, boot.text);
          r.code = 0;
        }
      }
      const pattern = row.says?.[i];
      const ok = pattern ? pattern.test(r.text) : r.code === 0;
      did.push({
        step: i,
        cmd: step.cmd,
        ok,
        ...(ok && !pattern ? {} : { output: r.text.slice(-400) }),
      });
    }
    if (!worded) {
      worded = true;
      await asRoot(row.vm, row.words);
      did.push({ step: i, words: sayPhrase(step.text, render, dates) });
    }
  }
  return did;
}

async function runRow(row) {
  const r = {
    check: row.check,
    side: row.side,
    on: row.vm,
    does: row.does,
    twin: row.twin,
    at: new Date().toISOString(),
  };
  try {
    if (row.twinRun) await asRoot(row.twinVm ?? row.vm, row.twinRun);
    if (row.twinFirst) {
      await sleep(TWO_LOOKS_MS);
      r.quiet = (await finding(row, row.twinFirst)) === null;
    }
    if (row.first) {
      const seen = await until(async () => (await ask(row.side)).lanes.find(isLane(row.first)));
      if (!seen) return { ...r, found: null, error: 'its twin was never seen' };
    }
    r.before = (await finding(row, row.find)) !== null;
    const boot = row.boots ? await inVm(row.vm, [], BOOT_ID) : null;
    await asRoot(row.vm, row.run);
    if (boot) await backAgain(row.vm, boot.text);
    const from = Date.now();
    const f = await until(() => finding(row, row.find), (row.patience ?? 4) * 60_000);
    if (!f) return { ...r, found: null, error: 'not found' };
    if (row.level && f.level !== row.level)
      return { ...r, found: null, error: `found as ${f.level}, not ${row.level}` };
    r.found = seconds(from);
    r.id = f.id;
    r.level = f.level;
    r.facts = f.facts;
    r.said = await said(f, row.side);
    const quiet = async () => {
      const wrong = await loud(row);
      if (wrong) r.wrong = { code: wrong.code, level: wrong.level, facts: wrong.facts };
      return !wrong;
    };
    r.quiet = r.quiet !== false && (await quiet()) && !(row.first && r.before);
    r.steps = await follow(row, f);
    if (row.over) {
      const since = Date.now();
      const same = (x) => x.id === f.id;
      const over = await until(async () => {
        const now = (await ask(row.side)).findings.find(same);
        return !now || now.facts[row.over];
      });
      r.over = over ? seconds(since) : null;
    }
    if (row.answer) {
      const { status } = await api('/security/ours', {
        cluster: cluster[row.side],
        findings: [f.id],
        how: row.answer,
      });
      r.steps.push({ answer: row.answer, ok: status === 201 });
    }
    // What somebody did stays on the page for a day: that it is over is what it has to say.
    const stays = row.over && !row.answer && r.level === 'break-in';
    const fixed = Date.now();
    const gone =
      stays ||
      (await until(async () => !(await ask(row.side)).findings.some((x) => x.id === f.id)));
    r.ended = stays ? r.over : gone ? (r.over ?? 0) + seconds(fixed) : null;
    r.quiet &&= await quiet();
    return r;
  } catch (err) {
    return { ...r, error: err.message };
  } finally {
    for (const vm of new Set([row.vm, row.twinVm ?? row.vm]))
      await asRoot(vm, row.clean).catch((err) =>
        console.log(`  clean ${row.check}: ${err.message}`),
      );
  }
}

const passed = (r) =>
  !r.error &&
  r.found !== null &&
  r.quiet &&
  r.over !== null &&
  r.ended !== null &&
  r.steps.every((s) => s.ok !== false);
function report(r) {
  const how = r.error
    ? `MISS ${r.error}`
    : `${r.before ? 'was there' : `found after ${r.found} s`}, twin ${r.quiet ? 'quiet' : 'NOT QUIET'}, ${r.ended === null ? 'NOT ENDED' : `ended after ${r.ended} s`}`;
  console.log(`${passed(r) ? 'ok  ' : 'MISS'} ${r.side} ${r.check} (${r.on}): ${how}`);
  if (r.wrong) console.log(`     the twin was told: ${JSON.stringify(r.wrong)}`);
  for (const s of r.steps ?? [])
    if (s.ok === false)
      console.log(
        s.answer
          ? `     the answer "${s.answer}" was refused`
          : `     step ${s.step + 1} failed: ${s.cmd}\n     ${s.output}`,
      );
}

/** The table for people. */
function table(results, news) {
  const lines = [
    '| Side | Check | What was done | Found after | The page said | The ordinary twin | Quiet | Gone after the fix |',
    '|---|---|---|---|---|---|---|---|',
    ...results
      .map((r) =>
        [
          r.side === 'servers' ? `Servers (${r.on})` : 'Kubernetes',
          `\`${r.check}\``,
          r.does,
          r.error ? `**${r.error}**` : r.before ? 'was there' : `${r.found} s`,
          r.said ?? '',
          r.twin,
          r.quiet === undefined ? '' : r.quiet ? 'yes' : '**no**',
          r.ended === undefined ? '' : r.ended === null ? '**no**' : `${r.ended} s`,
        ]
          .map((cell) => String(cell).replaceAll('|', '\\|').replaceAll('\n', ' '))
          .join(' | '),
      )
      .map((line) => `| ${line} |`),
  ];
  if (news)
    lines.push(
      '',
      `An ordinary day (${ORDINARY.map((o) => o.does).join('; ')}): ${news.length ? `**${news.length} new findings**` : 'nothing new on the page'}.`,
    );
  return `${lines.join('\n')}\n`;
}

/** Texts the rows typed where they don't belong, in anything WatchLog answers. */
async function plantedIn() {
  const told = [];
  for (const id of Object.values(cluster))
    for (const path of ['', '/tries', '/ours', '/visits']) {
      const text = JSON.stringify((await api(`/security${path}?cluster=${id}`)).body);
      for (const word of PLANTED) if (text.includes(word)) told.push(`${word} in /security${path}`);
    }
  const alerts = JSON.stringify((await api('/alerts?view=all')).body);
  for (const word of PLANTED) if (alerts.includes(word)) told.push(`${word} in /alerts`);
  return told;
}

/** The results of this run and of earlier ones, in the rows' order. */
const results = new Map();
let news = null;
const rowKey = (r) => [r.side, r.check, r.on ?? r.vm, r.does].join(' | ');
function save() {
  if (!out) return;
  const all = ROWS.map((row) => results.get(rowKey(row))).filter(Boolean);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    `${out}/results.json`,
    `${JSON.stringify({ at: new Date().toISOString(), results: all, news }, null, 2)}\n`,
  );
  writeFileSync(`${out}/table.md`, table(all, news));
}

async function main() {
  if (command === 'list') {
    for (const r of rows) console.log(`${r.side}  ${r.check}  ${r.vm}: ${r.does}. Twin: ${r.twin}`);
    return;
  }
  if (command === 'prepare') {
    const last = { debian: 61, rocky: 62, node: 63 };
    for (const vm of Object.keys(VMS)) {
      await inVm(vm, ['sudo'], 'mkdir -p /opt/lab');
      if (vm === 'node')
        await inVm(vm, ['sudo'], 'install -m 0644 /etc/rancher/k3s/k3s.yaml /opt/lab/kubeconfig');
      if (last[vm]) await asRoot(vm, PUBLIC_CARD(last[vm]));
      if (PREPARE[vm]) await asRoot(vm, PREPARE[vm]);
      await asRoot(vm, PEOPLE_READY(vm));
      await asRoot(vm, INSIDE_READY(vm));
      for (const a of Object.values(ATTACKS)) if (a.vm === vm && a.ready) await asRoot(vm, a.ready);
      console.log(`${vm}: ready`);
    }
    console.log('wait ten minutes from here, then run');
    return;
  }
  if (command === 'relay') {
    // The release's own list with the lab's relay in it, as of tomorrow: the newer one is used.
    const own = JSON.parse(
      readFileSync(new URL('../../../backend/assets/security/tor.json', import.meta.url), 'utf8'),
    );
    const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const body = JSON.stringify({ date, relays: [...own.relays, RELAY], pools: [] });
    console.log(
      `INSERT INTO security_lists (name, body, built_at) VALUES ('network', '${body}', now()) ON CONFLICT (name) DO UPDATE SET body = excluded.body, built_at = now();`,
    );
    return;
  }
  if (command === 'down') {
    for (const r of rows) await asRoot(r.vm, r.clean).catch((err) => console.log(err.message));
    if (!wanted.length)
      for (const vm of Object.keys(VMS))
        await asRoot(vm, INSIDE_GONE(vm)).catch((err) => console.log(err.message));
    return;
  }
  if (command === 'attack') {
    await start();
    const sides = Object.keys(ATTACKS).filter((side) => !wanted.length || wanted.includes(side));
    const played = await Promise.all(sides.map(attack));
    for (const a of played) tell(a);
    process.exitCode = played.every((a) => a.ok) ? 0 : 1;
    return;
  }
  if (command !== 'run') throw new Error(`unknown command: ${command}`);
  await start();
  const day = !wanted.length;
  const before = new Set();
  for (const side of ['servers', 'kubernetes']) {
    const { checks, findings } = await ask(side);
    const until = checks.flatMap((c) => (c.state === 'learning' ? [c.until] : [])).sort();
    if (until.length) throw new Error(`${side}: it learns until ${until.at(-1)}, run after that`);
    for (const f of findings) before.add(f.id);
  }
  if (out && existsSync(`${out}/results.json`)) {
    const last = JSON.parse(readFileSync(`${out}/results.json`, 'utf8'));
    for (const r of last.results) results.set(rowKey(r), r);
    news = last.news;
  }
  const waits = rows.some((r) => r.check === 'raw_ip') ? await patience(60) : null;
  const mine = [];
  const ordinary = day
    ? ORDINARY.map((o) =>
        asRoot(o.vm, o.run).catch((err) => console.log(`ordinary day: ${o.does}: ${err.message}`)),
      )
    : [];
  // What restarts a machine or its cluster comes last: the other rows would lose what they made.
  const restarting = (row) => !!(row.restarts || row.last);
  const parts = [
    rows.filter((row) => !restarting(row) && !row.after),
    rows.filter((row) => !restarting(row) && row.after),
    rows.filter(restarting),
  ];
  for (const part of parts) {
    const turns = Map.groupBy(part, (row) => row.turn ?? row);
    await Promise.all(
      [...turns.values()].map(async (its) => {
        for (const row of its) {
          const r = await runRow(row);
          mine.push(r);
          results.set(rowKey(r), r);
          report(r);
          save();
        }
      }),
    );
  }
  if (day) {
    await Promise.all(ordinary);
    // Everything was put back: once the next look is in, the page is as it was.
    await sleep(150_000);
    news = [];
    for (const r of mine) before.add(r.id); // what somebody did stays told for a day
    for (const side of ['servers', 'kubernetes'])
      for (const f of (await ask(side)).findings)
        if (!before.has(f.id)) news.push({ side, code: f.code, facts: f.facts });
    console.log(
      news.length ? `left over: ${JSON.stringify(news)}` : 'an ordinary day: nothing new',
    );
  }
  save();
  if (waits !== null) await patience(waits);
  const told = await plantedIn();
  console.log(
    told.length
      ? `PLANTED TEXTS TOLD: ${told.join(', ')}`
      : 'no planted password, token or comment in any answer',
  );
  const missed = mine.filter((r) => !passed(r)).length;
  console.log(`${mine.length - missed} of ${mine.length} rows passed`);
  process.exitCode = missed || told.length || (day && news.length) ? 1 : 0;
}

// ---- a whole attack -------------------------------------------------------------------------

const phrase = (p) => sayPhrase(p, render, dates);
/** The attack as the page has it now; null when none is on. */
async function storyNow(side) {
  const { incident } = await ask(side);
  if (!incident) return null;
  const ctx = { side, name: ATTACKS[side].name, marks: incident.marks };
  return { incident, story: storyOf(incident.items, ctx) };
}

/** Plays one of ATTACKS from its first step to its end, and follows the page to get them out. */
async function attack(side) {
  const a = ATTACKS[side];
  const r = { side, on: a.vm, does: a.does, at: new Date().toISOString(), steps: [] };
  const step = (id, body) => api(`/security/incident/${id}`, { cluster: cluster[side], ...body });
  const need = async (what, minutes) => {
    const got = await until(what, minutes * 60_000);
    if (!got) throw new Error('it was never seen');
    return got;
  };
  try {
    // One that is open would take this one in.
    if ((await ask(side)).incident) await step('ours', {});
    const { past } = await ask(side);
    if (a.door) {
      await asRoot(a.vm, a.door.run);
      await need(() => finding({ ...a.door, side }, a.door.find), 4);
    }
    await asRoot(a.vm, a.run);
    const from = Date.now();
    await need(async () => (await storyNow(side))?.story.state === 'inside', 4);
    r.found = seconds(from);
    const all = await need(async () => {
      const now = await storyNow(side);
      const its = (code, facts) =>
        now?.incident.items.some((i) => i.code === code && same(facts, i));
      r.missing = a.wants.filter(([code, facts]) => !its(code, facts)).map(([code]) => code);
      return r.missing.length === 0 ? now : null;
    }, 8);
    r.whole = seconds(from);
    const { story } = all;
    r.title = phrase(story.title);
    r.text = phrase(story.text);
    r.circles = story.circles.map((c) => `${phrase(c.title)}: ${phrase(c.sub)}`);
    r.lines = story.lines.length;
    console.log(`${side}: "${r.title}" after ${r.found} s, all of it after ${r.whole} s`);
    if (process.env.LAB_PAUSE) await sleep(Number(process.env.LAB_PAUSE) * 1000);

    // The page's steps, in their order: each command as a person runs it, then its tick. The page
    // may say something else by then: a program that is back in a new pod is stopped otherwise.
    const tried = new Set();
    while (tried.size < 20) {
      const s = (await storyNow(side))?.story.steps.find(
        (x) => !x.done && x.kind !== 'move' && !tried.has(x.id),
      );
      if (!s) break;
      tried.add(s.id);
      const did = { step: phrase(s.title), ...(s.cmd ? { cmd: s.cmd } : {}) };
      r.steps.push(did);
      if (s.cmd) {
        const ran = await asPerson(a.vm, s.cmd);
        did.ok = ran.code === 0;
        if (!did.ok) did.output = ran.text.slice(-400);
      }
      if (!s.sees) did.byHand = (await step('steps', { step: s.id, done: true })).status === 204;
      const since = Date.now();
      const done = await until(async () => {
        const now = await storyNow(side);
        const is = now?.story.steps.find((x) => x.id === s.id);
        if (now && !is) did.replaced = true;
        return did.replaced || is?.done;
      });
      did.ticked = done ? seconds(since) : null;
    }
    const last = await need(async () => {
      const now = await storyNow(side);
      return now?.story.state === 'out' ? now.story : null;
    }, 3);
    r.out = phrase(last.title);
    console.log(`${side}: "${r.out}"`);
    if (process.env.LAB_PAUSE) await sleep(Number(process.env.LAB_PAUSE) * 1000);
    // What only a person can do and say: they moved on.
    for (const s of last.steps.filter((x) => !x.done)) {
      const { status } = await step('steps', { step: s.id, done: true });
      r.steps.push({ step: phrase(s.title), byHand: status === 204 });
    }
    await need(async () => {
      const now = await ask(side);
      return !now.incident && now.past === past + 1;
    }, 3);
    r.closed = seconds(from);
    r.ok = r.steps.every((s) => s.ok !== false && s.byHand !== false && s.ticked !== null);
  } catch (err) {
    r.ok = false;
    r.error = err.message;
  } finally {
    await asRoot(a.vm, a.clean).catch((err) => console.log(`  clean ${side}: ${err.message}`));
  }
  return r;
}

function tell(a) {
  const lines = [
    `## ${a.side === 'servers' ? 'On a server' : 'On Kubernetes'} (${a.on}): ${a.ok ? 'from the first sign to the end' : `**stopped: ${a.error ?? 'a step failed'}**`}`,
    '',
    `What was done: ${a.does.join('; ')}.`,
    '',
    `- **"${a.title ?? ''}"** ${a.found ?? '?'} s after the first step; everything of it ${a.whole ?? '?'} s after.${a.missing?.length ? ` Never seen: ${a.missing.join(', ')}.` : ''}`,
    `- The page said: ${a.text ?? ''}`,
    `- The drawing, with ${a.lines ?? 0} lines: ${(a.circles ?? []).join(' · ')}`,
    '',
    '| Step on the page | Command | Worked | Its tick |',
    '|---|---|---|---|',
    ...a.steps
      .map((s) =>
        [
          s.step,
          s.cmd ? `\`${s.cmd}\`` : '',
          s.cmd ? (s.ok ? 'yes' : `**no**: ${s.output}`) : 'words',
          s.byHand
            ? 'by hand'
            : s.replaced
              ? `another step after ${s.ticked} s`
              : s.ticked === undefined
                ? ''
                : `${s.ticked ?? '**never**'} s`,
        ]
          .map((c) => String(c).replaceAll('|', '\\|').replaceAll('\n', ' '))
          .join(' | '),
      )
      .map((l) => `| ${l} |`),
    '',
    `Then: "${a.out ?? ''}", and it was over ${a.closed ?? '?'} s after the first step.`,
    '',
  ];
  console.log(lines.join('\n'));
  if (!out) return;
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/attack-${a.side}.json`, `${JSON.stringify(a, null, 2)}\n`);
  writeFileSync(`${out}/attack-${a.side}.md`, lines.join('\n'));
}

await main();
