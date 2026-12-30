// SPDX-License-Identifier: AGPL-3.0-only
// The version the docs and templates name is the newest release, and never one that can't be
// installed yet (ADR-364).
//   node --test scripts/release/named-version.test.mjs
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { join } from 'node:path';
import {
  allowed,
  FILES,
  headCommit,
  problems,
  readFiles,
  tagCommit,
  versionsIn,
  withVersion,
} from './named-version.mjs';
import { readIndex, ROOT } from './releases-index.mjs';

test('the docs and templates name the newest release', () => {
  const index = readIndex();
  const newest = index.releases[0].version;
  assert.deepEqual(
    problems(readFiles(), allowed(index, tagCommit(newest), headCommit())),
    [],
    `once v${newest} is out: node scripts/release/named-version.mjs set ${newest}`,
  );
});

test('no other file tells people to install a fixed version', () => {
  const tracked = spawnSync(
    'git',
    ['-C', ROOT, 'ls-files', '*.md', '*.yml', '*.yaml', '*.example', '*.txt', '*.sh'],
    { encoding: 'utf8' },
  );
  // Release notes, decisions and the spec tell what was true then; tests use made-up versions.
  const history = /^docs\/(releases|adr)\/|^docs\/(DECISIONS|SPEC)\.md$|testdata\/|^deploy\/test\//;
  const others = tracked.stdout
    .trim()
    .split('\n')
    .filter((f) => !history.test(f) && !FILES.includes(f))
    .filter((f) => versionsIn(readFileSync(join(ROOT, f), 'utf8')).length);
  assert.deepEqual(others, [], 'add them to FILES in named-version.mjs and to releasing.md');
});

test('docs/dev/releasing.md lists every file', () => {
  const page = readFileSync(join(ROOT, 'docs', 'dev', 'releasing.md'), 'utf8');
  assert.deepEqual(
    FILES.filter((f) => !page.includes(`\`${f}\``)),
    [],
  );
});

const index = { releases: [{ version: '1.38.0' }, { version: '1.37.1' }] };

test('a release that is being made is not named yet, and one that is out is', () => {
  assert.deepEqual(allowed(index, null, 'a'), ['1.37.1'], 'no tag');
  assert.deepEqual(allowed(index, 'a', 'a'), ['1.37.1'], 'the commit the tag points at');
  assert.deepEqual(allowed(index, 'a', 'b'), ['1.38.0'], 'any commit after it');
  assert.deepEqual(allowed(index, undefined, 'b'), ['1.38.0', '1.37.1'], "couldn't look");
});

test('a forgotten, a hurried and a half-done change are caught', () => {
  const guide = (a, b) =>
    `helm install x --version ${a} \\\ncurl https://raw.githubusercontent.com/watchlog-light/watchlog/v${b}/deploy/docker/compose.yaml`;
  assert.deepEqual(problems({ g: guide('1.38.0', '1.38.0') }, ['1.38.0']), []);
  assert.match(problems({ g: guide('1.33.0', '1.33.0') }, ['1.38.0'])[0], /names 1\.33\.0/);
  assert.match(problems({ g: guide('1.38.0', '1.37.1') }, ['1.38.0'])[0], /names 1\.37\.1/);
  assert.match(problems({ g: 'no command' }, ['1.38.0'])[0], /names no version/);
});

test('setting it changes each place and nothing else', () => {
  for (const [file, text] of Object.entries(readFiles())) {
    const changed = withVersion(text, '9.8.7');
    assert.deepEqual([...new Set(versionsIn(changed))], ['9.8.7'], file);
    assert.equal(withVersion(changed, versionsIn(text)[0]), text, file);
  }
});
