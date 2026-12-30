#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The version the docs and templates tell people to install (ADR-364). It follows a release
// instead of travelling in its commit: `main` never names a version nobody can install yet,
// and never stays on an old one either, as it did from 1.34.0 to 1.37.1.
//
//   node scripts/release/named-version.mjs            what each file names, and what is wrong
//   node scripts/release/named-version.mjs set X.Y.Z  writes a published version everywhere
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndex, ROOT } from './releases-index.mjs';

/** Every file that names it. docs/dev/releasing.md lists the same ones. */
export const FILES = [
  'README.md',
  'docs/site/install.md',
  'docs/site/configuration.md',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/workflows/verify-release.yml',
];

/** How a file names it: a command that installs it, or an example of a version. */
const NAMED = [
  /--version (\d+\.\d+\.\d+)/g,
  /watchlog-light\/watchlog\/(?:blob\/|tree\/|releases\/download\/)?v(\d+\.\d+\.\d+)\//g,
  /WATCHLOG_VERSION=(\d+\.\d+\.\d+)/g,
  /pin it, e\.g\. `(\d+\.\d+\.\d+)`/g,
  /^ *placeholder: (\d+\.\d+\.\d+)$/gm,
  /without the v, e\.g\. (\d+\.\d+\.\d+)/g,
];

/** The versions a text names, one for each place. */
export const versionsIn = (text) => NAMED.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]));

/** The text with <version> in each of those places. */
export const withVersion = (text, version) =>
  NAMED.reduce((t, re) => t.replace(re, (all, old) => all.replace(old, version)), text);

/**
 * The versions the files may name now. `tag` is the newest release's tag: the commit it points
 * at, null when there is none yet, undefined when we couldn't look. While that release is being
 * made (no tag, or this is the commit it tags) the files keep the one before it; from the next
 * commit on they name the new one.
 */
export function allowed(index, tag, head) {
  const [newest, before] = index.releases.map((r) => r.version);
  if (tag === undefined) return [newest, before];
  return tag === null || tag === head ? [before] : [newest];
}

/** Every problem, as sentences; [] when they are right. */
export function problems(files, versions) {
  const out = [];
  for (const [file, text] of Object.entries(files)) {
    const found = [...new Set(versionsIn(text))];
    if (!found.length) out.push(`${file} names no version: is it still one of the files?`);
    for (const v of found)
      if (!versions.includes(v))
        out.push(`${file} names ${v}, and it should be ${versions.join(' or ')}`);
  }
  return out;
}

export const readFiles = (root = ROOT) =>
  Object.fromEntries(FILES.map((f) => [f, readFileSync(join(root, f), 'utf8')]));

const git = (...args) =>
  spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', timeout: 20_000 });

/** This commit, or '' when the files are changed and not committed: that is the next one. */
export const headCommit = () =>
  git('diff', '--quiet', 'HEAD', '--', ...FILES).status === 0
    ? git('rev-parse', 'HEAD').stdout.trim()
    : '';

/** The commit a version's tag points at: from this checkout, else from its origin (CI has no tags). */
export function tagCommit(version) {
  const local = git('rev-parse', '-q', '--verify', `refs/tags/v${version}^{commit}`);
  if (local.status === 0) return local.stdout.trim();
  const remote = git('ls-remote', 'origin', `refs/tags/v${version}`, `refs/tags/v${version}^{}`);
  if (remote.status !== 0) return undefined;
  // An annotated tag has two lines; the last one, with ^{}, is its commit.
  return remote.stdout.trim().split('\n').at(-1).split('\t')[0] || null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, version] = process.argv.slice(2);
  if (cmd === 'set') {
    if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
      console.error('usage: named-version.mjs set X.Y.Z');
      process.exit(2);
    }
    // The last thing a release does is to attach its files, so this one says it is out.
    const asset = `https://github.com/watchlog-light/watchlog/releases/download/v${version}/SHA256SUMS`;
    const res = await fetch(asset, { method: 'HEAD' });
    if (!res.ok) {
      console.error(`${version} can't be installed yet: ${asset} answers ${res.status}.`);
      process.exit(1);
    }
    for (const [file, text] of Object.entries(readFiles()))
      writeFileSync(join(ROOT, file), withVersion(text, version));
  } else if (cmd) {
    console.error('usage: named-version.mjs [set X.Y.Z]');
    process.exit(2);
  }
  const files = readFiles();
  for (const [file, text] of Object.entries(files))
    console.log(`${file}: ${versionsIn(text).join(', ')}`);
  const index = readIndex();
  const found = problems(files, allowed(index, tagCommit(index.releases[0].version), headCommit()));
  if (found.length) {
    console.error(found.join('\n'));
    process.exit(1);
  }
}
