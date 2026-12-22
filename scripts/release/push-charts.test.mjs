// SPDX-License-Identifier: AGPL-3.0-only
// push-charts.sh against a fake helm and cosign: a push or a signature that fails for a while is
// tried again, one that never works ends the job with its own error on the page.
//   node --test scripts/release/push-charts.test.mjs
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './releases-index.mjs';

const DIGEST = `sha256:${'a'.repeat(64)}`;

/** Runs the script with a helm and a cosign that each fail `n` times per chart. */
function run(
  t,
  {
    helm = 0,
    cosign = 0,
    charts = ['watchlog-1.0.0.tgz', 'watchlog-agent-1.0.0.tgz'],
    digest = true,
  },
) {
  const dir = mkdtempSync(join(tmpdir(), 'push-charts-'));
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'charts'));
  for (const c of charts) writeFileSync(join(dir, 'charts', c), '');
  const fake = (name, fails, ok, error) => {
    writeFileSync(
      join(dir, 'bin', name),
      `#!/usr/bin/env bash
echo "$*" >> "${dir}/${name}.log"
key=$(basename "\${!#}"); [ ${name} = helm ] && key=$(basename "$2")
n=$(cat "${dir}/${name}-$key" 2>/dev/null || echo 0); echo $((n + 1)) > "${dir}/${name}-$key"
if [ "$n" -lt ${fails} ]; then echo "${error}" >&2; exit 3; fi
${ok}
`,
    );
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  fake(
    'helm',
    helm,
    `name=$(basename "$2" .tgz); echo "Pushed: ghcr.io/x/charts/\${name%-*}:\${name##*-}"${digest ? `; echo "Digest: ${DIGEST}"` : ''}`,
    'Error: 503 from the registry',
  );
  fake('cosign', cosign, 'echo signed', 'Error: signing: no answer from the log');
  const r = spawnSync(
    join(ROOT, 'scripts', 'release', 'push-charts.sh'),
    [join(dir, 'charts'), 'oci://ghcr.io/x/charts'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        RETRY_PAUSES: '0 0 0',
      },
    },
  );
  const calls = (name) =>
    existsSync(join(dir, `${name}.log`))
      ? readFileSync(join(dir, `${name}.log`), 'utf8')
          .trim()
          .split('\n')
      : [];
  return { code: r.status, out: r.stdout + r.stderr, helm: calls('helm'), cosign: calls('cosign') };
}

test('pushes and signs each chart once when nothing fails', (t) => {
  const r = run(t, {});
  assert.equal(r.code, 0, r.out);
  assert.equal(r.helm.length, 2);
  assert.deepEqual(
    r.cosign,
    [
      `sign --yes ghcr.io/x/charts/watchlog-agent@${DIGEST}`,
      `sign --yes ghcr.io/x/charts/watchlog@${DIGEST}`,
    ].sort((a, b) => r.cosign.indexOf(a) - r.cosign.indexOf(b)),
  );
});

test('a push that fails twice and then works passes, with its error shown', (t) => {
  const r = run(t, { helm: 2 });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.helm.length, 6);
  assert.equal(r.cosign.length, 2);
  assert.match(r.out, /Error: 503 from the registry/);
});

test('a push that always fails ends the job after four attempts, with its error', (t) => {
  const r = run(t, { helm: 99 });
  assert.equal(r.code, 3);
  assert.equal(r.helm.length, 4);
  assert.equal(r.cosign.length, 0);
  assert.match(
    r.out,
    /::error::helm push \S+ failed 4 times \(exit 3\): Error: 503 from the registry/,
  );
});

test('a signature is tried again too, without a second push', (t) => {
  const r = run(t, { cosign: 2 });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.helm.length, 2);
  assert.equal(r.cosign.length, 6);
  const never = run(t, { cosign: 99 });
  assert.equal(never.code, 3);
  assert.match(never.out, /::error::cosign sign \S+ failed 4 times .*no answer from the log/);
});

test('no chart, or no digest, is an error', (t) => {
  assert.equal(run(t, { charts: [] }).code, 1);
  const r = run(t, { digest: false });
  assert.equal(r.code, 1);
  assert.match(r.out, /printed no digest/);
});
