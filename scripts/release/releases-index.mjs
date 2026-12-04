#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// docs/releases/index.json: one entry per published release (ADR-261), the source of the
// changelog on watchlog.io. scripts/release/changelog.sh never prints it, so the GitHub
// release text is the note alone. Each entry: the version, its date (the tag's, in UTC), its
// kind (the first published release of a minor line is its feature release, every later one a
// fix), one category or two, a title in a few plain words, a summary of one or two sentences,
// up to three highlights (feature releases only), an optional picture name (the site's) and an
// optional docs page (docs/site/<docs>.md). Tags whose release was never published are listed
// under `unpublished`, with the reason.
//
//   node scripts/release/releases-index.mjs check [<version>]
// checks the whole file against docs/releases/v*.md, and that <version> has its entry.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CATEGORIES = ['Applications', 'Servers', 'Network', 'Cloud', 'Enterprise', 'Platform'];
const VERSION = /^\d+\.\d+\.\d+$/;
const NAME = /^[a-z0-9-]+(\/[a-z0-9-]+)?$/;

/** Versions compared as numbers, newest first. */
export const byVersionDesc = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
};
const minor = (v) => v.split('.').slice(0, 2).join('.');
/** Sentences in a text: a full stop, question or exclamation mark before a space or the end. */
const sentences = (s) => (s.match(/[.!?](?=\s|$)/g) ?? []).length;

/** Every problem with the index, as sentences; [] when it is right. */
export function problems(index, root = ROOT) {
  const out = [];
  const add = (v, msg) => out.push(`${v}: ${msg}`);
  if (!index || !Array.isArray(index.releases) || !Array.isArray(index.unpublished))
    return ['index.json needs "releases" and "unpublished" lists'];
  const notes = readdirSync(join(root, 'docs', 'releases'))
    .map((f) => /^v(\d+\.\d+\.\d+)\.md$/.exec(f)?.[1])
    .filter(Boolean);
  const listed = index.releases.map((r) => r.version);
  const unpublished = index.unpublished.map((u) => u.version);
  const seen = new Set();
  for (const v of [...listed, ...unpublished]) {
    if (seen.has(v)) add(v, 'listed twice');
    seen.add(v);
  }
  for (const v of notes) if (!seen.has(v)) add(v, 'has a release note but no entry in index.json');
  for (const u of index.unpublished) {
    if (!VERSION.test(u.version ?? '')) add(u.version, 'not a version');
    if (typeof u.reason !== 'string' || u.reason.length < 10) add(u.version, 'needs a reason');
  }
  const sorted = [...listed].sort(byVersionDesc);
  if (sorted.join() !== listed.join()) out.push('releases must be listed newest first');
  // The first published release of each minor line is its feature release.
  const first = new Map();
  for (const v of [...listed].reverse()) if (!first.has(minor(v))) first.set(minor(v), v);
  let later = null;
  for (const r of index.releases) {
    const v = r.version;
    if (!VERSION.test(v ?? '')) {
      add(v, 'not a version');
      continue;
    }
    const keys = Object.keys(r).filter(
      (k) =>
        ![
          'version',
          'date',
          'kind',
          'categories',
          'title',
          'summary',
          'highlights',
          'picture',
          'docs',
        ].includes(k),
    );
    if (keys.length) add(v, `unknown fields: ${keys.join(', ')}`);
    if (!existsSync(join(root, 'docs', 'releases', `v${v}.md`))) add(v, 'has no release note');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? '')) add(v, 'date must be YYYY-MM-DD (UTC)');
    else if (later && r.date > later) add(v, 'is dated after a newer release');
    later = r.date ?? later;
    const kind = first.get(minor(v)) === v ? 'feature' : 'fix';
    if (r.kind !== kind)
      add(v, `kind must be "${kind}" (the first release of ${minor(v)} is its feature release)`);
    const cats = r.categories;
    if (!Array.isArray(cats) || cats.length < 1 || cats.length > 2) add(v, 'one category or two');
    else
      for (const c of cats)
        if (!CATEGORIES.includes(c))
          add(v, `category "${c}" is not one of ${CATEGORIES.join(', ')}`);
    if (Array.isArray(cats) && new Set(cats).size !== cats.length) add(v, 'a category twice');
    if (typeof r.title !== 'string' || r.title.length < 3 || r.title.length > 70)
      add(v, 'title: a few plain words (3 to 70 characters)');
    else if (/\.$/.test(r.title)) add(v, 'title: no full stop');
    if (typeof r.summary !== 'string' || r.summary.length < 20 || r.summary.length > 330)
      add(v, 'summary: one or two sentences (20 to 330 characters)');
    else if (sentences(r.summary) < 1 || sentences(r.summary) > 2)
      add(v, 'summary: one or two sentences, each ending in a full stop');
    if (r.highlights !== undefined) {
      if (kind === 'fix') add(v, 'a fix release has no highlights');
      else if (!Array.isArray(r.highlights) || r.highlights.length < 1 || r.highlights.length > 3)
        add(v, 'up to three highlights');
      else
        for (const h of r.highlights)
          if (typeof h !== 'string' || h.length < 5 || h.length > 110)
            add(v, 'a highlight: 5 to 110 characters');
    }
    if (r.picture !== undefined) {
      if (kind === 'fix') add(v, 'a fix release has no picture');
      if (!NAME.test(r.picture ?? '')) add(v, 'picture: a name such as "nginx/nginx-hero"');
    }
    if (
      r.docs !== undefined &&
      !(NAME.test(r.docs) && existsSync(join(root, 'docs', 'site', `${r.docs}.md`)))
    )
      add(v, `docs: no docs/site/${r.docs}.md`);
  }
  return out;
}

export const readIndex = (root = ROOT) =>
  JSON.parse(readFileSync(join(root, 'docs', 'releases', 'index.json'), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, version] = process.argv.slice(2);
  if (cmd !== 'check') {
    console.error('usage: releases-index.mjs check [<version>]');
    process.exit(2);
  }
  let index;
  try {
    index = readIndex();
  } catch (e) {
    console.error(`docs/releases/index.json: ${e.message}`);
    process.exit(1);
  }
  const found = problems(index);
  if (version && !index.releases?.some((r) => r.version === version))
    found.unshift(
      `${version}: no entry in docs/releases/index.json. Write it (date, kind, categories, title, summary, highlights) before tagging.`,
    );
  if (found.length) {
    console.error(`docs/releases/index.json:\n  ${found.join('\n  ')}`);
    process.exit(1);
  }
}
