// SPDX-License-Identifier: AGPL-3.0-only
// publish-images.sh against a fake docker and cosign: an image the registry doesn't take, or
// doesn't find for a moment, is tried again; one that isn't what was built is never signed.
//   node --test scripts/release/publish-images.test.mjs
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

const IMAGES = ['agent', 'cluster-agent', 'integrations', 'prober', 'backend', 'web'];
const sha = (c) => `sha256:${c.repeat(64)}`;
const linux = (architecture) => ({ platform: { os: 'linux', architecture } });
const attestation = {
  platform: { os: 'unknown', architecture: 'unknown' },
  annotations: { 'vnd.docker.reference.type': 'attestation-manifest' },
};
const GOOD = {
  digest: sha('d'),
  manifests: [linux('amd64'), attestation, linux('arm64'), attestation],
};

/** Runs the script; tagging, reading back and signing each fail `n` times for each image. */
function run(t, { create = 0, inspect = 0, cosign = 0, manifest = GOOD, tag = 'latest' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'publish-images-'));
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'digests'));
  for (const i of IMAGES) {
    if (i === 'web') writeFileSync(join(dir, 'digests', 'web-multi'), sha('c'));
    else
      for (const a of ['amd64', 'arm64'])
        writeFileSync(join(dir, 'digests', `${i}-${a}`), sha('a'));
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const fake = (name, body) => {
    writeFileSync(
      join(dir, 'bin', name),
      `#!/usr/bin/env bash
again() { # name, times to fail, message
  local n; n=$(cat "${dir}/n-$1" 2>/dev/null || echo 0); echo $((n + 1)) > "${dir}/n-$1"
  [ "$n" -ge "$2" ] || { echo "$3" >&2; exit 3; }
}
${body}
`,
    );
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  fake(
    'docker',
    `if [ "$3" = create ]; then
  image=\${5##*/}; echo "$*" >> "${dir}/create-\${image%%:*}.log"
  again "create-\${image%%:*}" ${create} "ERROR: failed to copy"
else
  image=\${4##*/}; echo "$*" >> "${dir}/inspect-\${image%%:*}.log"
  again "inspect-\${image%%:*}" ${inspect} "ERROR: $4: not found"
  cat "${dir}/manifest.json"
fi`,
  );
  fake('cosign', `echo "$*" >> "${dir}/cosign.log"; again cosign ${cosign} "Error: signing"`);
  const r = spawnSync(
    join(ROOT, 'scripts', 'release', 'publish-images.sh'),
    [join(dir, 'digests'), 'ghcr.io/x', '1.2.3', ...(tag ? [tag] : [])],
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
  return { code: r.status, out: r.stdout + r.stderr, calls };
}
const SIGNED = [`sign --yes ${IMAGES.map((i) => `ghcr.io/x/${i}@${GOOD.digest}`).join(' ')}`];

test('tags each image from its digests, reads it back and signs all six', (t) => {
  const r = run(t);
  assert.equal(r.code, 0, r.out);
  const base = 'buildx imagetools create -t ghcr.io/x';
  assert.deepEqual(r.calls('create-agent'), [
    `${base}/agent:1.2.3 -t ghcr.io/x/agent:latest ghcr.io/x/agent@${sha('a')} ghcr.io/x/agent@${sha('a')}`,
  ]);
  assert.deepEqual(r.calls('create-web'), [
    `${base}/web:1.2.3 -t ghcr.io/x/web:latest ghcr.io/x/web@${sha('c')}`,
  ]);
  assert.deepEqual(r.calls('cosign'), SIGNED);
  for (const i of IMAGES) assert.match(r.out, new RegExp(`^${i}:1\\.2\\.3 = ${GOOD.digest} `, 'm'));
});

test('a dry run moves no other tag', (t) => {
  const r = run(t, { tag: '' });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.calls('create-agent').join(), /latest/);
});

test('"not found" straight after the push is read again (1.37.0), and so is a dropped copy', (t) => {
  const r = run(t, { create: 1, inspect: 2 });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls('create-backend').length, 2);
  assert.equal(r.calls('inspect-backend').length, 3);
  assert.match(r.out, /ERROR: ghcr\.io\/x\/backend:1\.2\.3: not found/);
  assert.deepEqual(r.calls('cosign'), SIGNED);
});

test('an image that never shows up ends the job with its error, and nothing is signed', (t) => {
  const r = run(t, { inspect: 99 });
  assert.equal(r.code, 1);
  assert.equal(r.calls('inspect-web').length, 4);
  assert.match(r.out, /::error::reading web back failed 4 times .*web:1\.2\.3: not found/);
  assert.equal(r.calls('cosign').length, 0);
});

test('an image that isn’t what was built fails at once and is never signed', (t) => {
  const noArm = run(t, { manifest: { ...GOOD, manifests: [linux('amd64'), attestation] } });
  assert.equal(noArm.code, 1);
  assert.equal(noArm.calls('inspect-web').length, 1);
  assert.match(noArm.out, /::error::web: platforms 'amd64', 1 attestation manifests/);
  assert.equal(noArm.calls('cosign').length, 0);
  // Without a digest there is nothing to sign: it used to sign an empty address.
  const empty = run(t, { manifest: { ...GOOD, digest: '' } });
  assert.equal(empty.code, 1);
  assert.equal(empty.calls('cosign').length, 0);
});

test('a signature is tried again without a second push', (t) => {
  const r = run(t, { cosign: 2 });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls('cosign').length, 3);
  assert.equal(r.calls('create-agent').length, 1);
  const never = run(t, { cosign: 99 });
  assert.equal(never.code, 3);
  assert.match(never.out, /::error::cosign sign failed 4 times/);
});
