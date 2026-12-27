// SPDX-License-Identifier: AGPL-3.0-only
// CI's tests run against our own copies of outside images, by digest (ADR-342): what
// .github/pinned-images.txt lists as mirrored is what ci.yml's service containers name.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const at = (p) => new URL(`../../${p}`, import.meta.url);
const refs = Object.fromEntries(
  execFileSync('bash', [at('scripts/ci/test-images.sh').pathname, 'refs'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.split(/=(.*)/s).slice(0, 2)),
);
const ci = readFileSync(at('.github/workflows/ci.yml'), 'utf8');

test('each mirrored image has a reference by digest, and one key', () => {
  assert.ok(Object.keys(refs).length >= 8);
  for (const [k, ref] of Object.entries(refs)) {
    assert.match(k, /^[a-z][a-z0-9_]+$/); // what a workflow output may be named
    assert.match(ref, /^ghcr\.io\/watchlog-light\/ci-images@sha256:[0-9a-f]{64}$/);
  }
  const list = readFileSync(at('.github/pinned-images.txt'), 'utf8').split(
    '# --- Tests: mirrored',
  )[1];
  const lines = list.split('\n').filter((l) => l && !l.startsWith('#') && l.includes('@sha256:'));
  assert.equal(lines.length, Object.keys(refs).length);
});

test('every service container names a copy, and the job that reads the list gives it', () => {
  const images = [...ci.matchAll(/^ {8}image: (.+)$/gm)].map((m) => m[1]);
  assert.ok(images.length >= 15);
  for (const image of images) {
    if (image.startsWith('ghcr.io/axllent/mailpit@sha256:')) continue; // on GHCR already
    const key = /^\$\{\{ needs\.images-list\.outputs\.(\w+) \}\}$/.exec(image)?.[1];
    assert.ok(key, `${image} is not one of our copies`);
    assert.ok(refs[key], `${key} is not in .github/pinned-images.txt`);
    assert.ok(
      ci.includes(`      ${key}: \${{ steps.refs.outputs.${key} }}\n`),
      `${key} is no output`,
    );
  }
});

test('each job with such a service waits for the list', () => {
  for (const job of ci.split(/^(?= {2}[a-z][\w-]*:$)/m)) {
    if (!/image: \$\{\{ needs\.images-list/.test(job)) continue;
    assert.match(job, /^ {4}needs: images-list$/m, job.split('\n')[0]);
  }
});
