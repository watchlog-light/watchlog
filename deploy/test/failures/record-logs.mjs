#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Records what real programs write before they stop (ADR-338): each case of log-cases.mjs runs in
// a container of the lab's VM, and its last lines, exit code and end go to
// backend/test/fixtures/log-lines/<program>.json, which the unit tests of the log patterns read.
// Nothing there is written from memory. To record again (a new version of a program):
//
//   VM=watchlog-demo node deploy/test/failures/record-logs.mjs [program or program/case…]
//
// Then make them what the agent sends, redacted (its test fails until they are):
//
//   (cd agent && go test ./internal/logs -run TestRecordedLines -update)
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { CASES, IMAGES, PREPARE, CLEAN } from './log-cases.mjs';

const vm = process.env.VM ?? 'watchlog-demo';
const wanted = process.argv.slice(2);
const cases = CASES.filter(
  (c) => !wanted.length || wanted.some((w) => w === c.program || w === `${c.program}/${c.id}`),
);

function inVm(script) {
  return new Promise((resolve, reject) => {
    const p = spawn('limactl', ['shell', '--workdir', '/tmp', vm, 'bash', '-s']);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err.slice(-600)}`)),
    );
    p.stdin.end(`${script}\n`);
  });
}

const b64 = (s) => Buffer.from(s).toString('base64');

async function record(c) {
  const box = `wl-log-${c.program}-${c.id}`;
  const files = Object.entries(c.files ?? {})
    .map(
      ([path, text]) => `mkdir -p "$(dirname ${path})" && echo ${b64(text)} | base64 -d > ${path}`,
    )
    .join('\n');
  // The case's own files are written inside, so that its paths are the ones the program names.
  const start = `${files}\n${c.setup ?? ''}\nexec ${c.run}`;
  const out = await inVm(`
    docker rm -f ${box} >/dev/null 2>&1
    docker run -d --name ${box} --network wl-logs ${c.docker ?? ''} --entrypoint sh \
      ${IMAGES[c.image ?? c.program]} -c "echo ${b64(start)} | base64 -d > /tmp/start.sh; exec sh /tmp/start.sh" >/dev/null
    for i in $(seq 45); do
      [ "$(docker inspect -f '{{.State.Running}}' ${box})" = false ] && break
      sleep 1
    done
    docker inspect -f '{{.State.ExitCode}} {{.State.FinishedAt}} {{.State.Running}}' ${box}
    docker logs -t --tail 200 ${box} 2>&1
    docker rm -f ${box} >/dev/null 2>&1`);
  const [state, ...lines] = out.trimEnd().split('\n');
  const [exitCode, finishedAt, running] = state.split(' ');
  if (running === 'true') throw new Error(`${box} never ended:\n${lines.join('\n')}`);
  return {
    case: c.id,
    ...(c.expect === undefined ? {} : { expect: c.expect }),
    exitCode: Number(exitCode),
    finishedAt,
    lines: lines.map((l) => {
      const at = l.indexOf(' ');
      return at < 0 ? { ts: l, text: '' } : { ts: l.slice(0, at), text: l.slice(at + 1) };
    }),
  };
}

await inVm(PREPARE);
const got = new Map();
const next = cases.values();
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (const c of next) {
      try {
        const r = await record(c);
        got.set(`${c.program}/${c.id}`, r);
        console.log(`${c.program}/${c.id}: exit ${r.exitCode}, ${r.lines.at(-1)?.text ?? ''}`);
      } catch (e) {
        console.error(`MISS ${c.program}/${c.id}: ${e.message}`);
        process.exitCode = 1;
      }
    }
  }),
);
for (const program of new Set(cases.map((c) => c.program))) {
  const path = new URL(`../../../backend/test/fixtures/log-lines/${program}.json`, import.meta.url);
  const old = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).runs : [];
  const runs = CASES.filter((c) => c.program === program)
    .map((c) => got.get(`${program}/${c.id}`) ?? old.find((r) => r.case === c.id))
    .filter(Boolean);
  writeFileSync(path, `${JSON.stringify({ image: IMAGES[program], runs }, null, 2)}\n`);
}
if (!wanted.length) await inVm(CLEAN);
