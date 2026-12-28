// SPDX-License-Identifier: AGPL-3.0-only
// docs/releases/index.json (ADR-261): right for every release note, dated by its tag in UTC,
// required by changelog.sh for a real release, and never part of the GitHub release text.
//   node --test scripts/release/releases-index.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { join } from 'node:path';
import { problems, readIndex, ROOT } from './releases-index.mjs';

const index = readIndex();
const changelog = join(ROOT, 'scripts', 'release', 'changelog.sh');
const git = (...args) => spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });

test('the index is right for every release note', () => {
  assert.deepEqual(problems(index), []);
});

test('each entry is dated by its tag, in UTC, where the tag is here', () => {
  let checked = 0;
  for (const r of index.releases) {
    const tag = git(
      'for-each-ref',
      `refs/tags/v${r.version}`,
      '--format=%(objecttype) %(taggerdate:unix) %(committerdate:unix)',
    );
    const [type, tagger, committer] = tag.stdout.trim().split(' ');
    if (!type) continue; // a shallow checkout without tags
    const seconds = Number(type === 'tag' ? tagger : committer);
    assert.equal(
      r.date,
      new Date(seconds * 1000).toISOString().slice(0, 10),
      `${r.version}'s date`,
    );
    checked++;
  }
  if (checked) assert.ok(checked > 10);
});

test('a note links only to docs pages that exist (docs/site is watchlog.io/docs)', () => {
  const dir = join(ROOT, 'docs', 'releases');
  const missing = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) =>
      [...readFileSync(join(dir, f), 'utf8').matchAll(/watchlog\.io\/docs\/([a-z-]+)\/?/g)]
        .map((m) => m[1])
        // The security page is watchlog.io/security/, not one under /docs/.
        .filter(
          (page) =>
            page === 'security' ||
            !['', 'integrations'].some((at) =>
              existsSync(join(ROOT, 'docs', 'site', at, `${page}.md`)),
            ),
        )
        .map((page) => `${f}: ${page}`),
    );
  assert.deepEqual(missing, []);
});

test('the checks catch what they are for', () => {
  const copy = structuredClone(index);
  const fix = copy.releases.find((r) => r.kind === 'fix');
  fix.kind = 'feature';
  fix.highlights = ['a', 'b', 'c', 'd'];
  fix.categories = ['Marketing'];
  delete copy.releases[0].title;
  copy.unpublished = copy.unpublished.slice(1);
  const found = problems(copy).join('\n');
  for (const want of [
    'kind must be "fix"',
    'no highlights',
    'category "Marketing"',
    'title:',
    'no entry in index.json',
  ])
    assert.match(found, new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('changelog.sh refuses a release without an entry, and lets a dry run through', () => {
  const missing = spawnSync(changelog, ['v99.0.0', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /99\.0\.0: no entry in docs\/releases\/index\.json/);
  const dry = spawnSync(changelog, ['v0.0.0-dryrun.1', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
});

test('the GitHub release text is the note and the commits, never the index', () => {
  const latest = index.releases[0];
  const out = execFileSync(changelog, [`v${latest.version}`, 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, new RegExp(`^# WatchLog ${latest.version.replace(/\./g, '\\.')}`, 'm'));
  assert.ok(!out.includes(latest.summary), "the entry's summary is not in the release text");
  assert.ok(!out.includes('"version"'));
});
