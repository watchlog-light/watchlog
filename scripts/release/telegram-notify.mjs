#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Announces a release on the project's Telegram channel (ADR-282): a short post written from
// the release's note, docs/releases/vX.Y.Z.md, with a button to the GitHub release.
//
//   node scripts/release/telegram-notify.mjs vX.Y.Z [--dry-run]
//
// --dry-run prints the exact message and its buttons and sends nothing; it needs no
// configuration. A real send reads TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from the
// environment; TELEGRAM_STAR_BUTTON=false leaves the star button out. Neither the token nor
// the chat is ever printed.
//
// What the post takes from a note (ADR-283):
//   - "## In short", when the note has it (every note from 1.12.4 on): its first sentence is the
//     summary and its bullets are the list, whole; nothing else of the note is quoted. The
//     list is headed "What's new" when the release has features, else "What we fixed". The
//     comment <!-- telegram: skip --> in it means no post at all: the script says so and sends
//     nothing. Being a comment, it shows neither on GitHub nor on the site's changelog;
//   - without it (older notes): the title after "# WatchLog X.Y.Z:", then the first sentence of
//     the paragraph under it; the first sentence of each top-level bullet of "What's new" (or
//     "What ships", "Added"), or the fixes when there are none, then the changes, then the
//     bullets under the title. Bullets about our own work (tests, CI, refactoring, lint,
//     dependency updates) are left out. Six at most, then "…and N more";
//   - the upgrade line: "pull the new images, no manual steps" unless the note's upgrade
//     section ("Upgrading", "What changes for an existing install") starts with anything other
//     than "Nothing to do" or "No manual steps"; then the post points at that section.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO = 'https://github.com/watchlog-light/watchlog';
export const MAX_BULLETS = 6;
/** The post's length as Telegram shows it: the text without its tags. */
export const MAX_CHARS = 900;
/** The summary's one or two sentences together. */
const MAX_SUMMARY = 280;
const TAG = /^v\d+\.\d+\.\d+$/;
const DEFAULT_UPGRADE = 'Upgrade: pull the new images, no manual steps.';
/** A wait Telegram asks for beyond this ends the attempt: the post can be sent again later. */
const MAX_WAIT_SECONDS = 60;

/** "## In short": at most this many bullets (ADR-283). */
export const MAX_IN_SHORT = 4;
/** The comment in "## In short" that keeps the release off the channel. */
export const SKIP_MARKER = '<!-- telegram: skip -->';
const SKIP = /^<!--\s*telegram\s*:\s*skip\s*-->$/i;
/** What a skip comment becomes before the other comments go: a line no note can hold. */
const SKIP_LINE = '\u0000telegram-skip\u0000';
/** The visible marker it replaced (ADR-285), which no longer keeps a release off. */
const OLD_MARKER = /^(?:[-*+]\s+)?not announced\.?$/i;

/**
 * Bullets about our own work rather than the product, which an older note without "In short"
 * may list: a test of a page, a backend or end-to-end test, CI's runs, a refactor, lint,
 * dependency updates, the toolchain a binary builds with. By phrase, not by word: "tests the
 * login before you save", the Test button and "POST /api/v1/events from CI" are for users.
 */
const INTERNAL = [
  /\b(?:tests?|test suites?) (?:of|for) the\b/i,
  /\b(?:backend|frontend|web|agent|unit|e2e|end-to-end|integration|flaky|our|timing) tests?\b/i,
  /\bCI(?:'s)? (?:run|runs|job|jobs|check|checks|pipeline|workflow|failed|fails|passed|passes)\b/i,
  /\brefactor/i,
  /\blint(?:s|ing|er)?\b/i,
  /^dependenc(?:y|ies)\b/i,
  /\bdependenc(?:y|ies) (?:update|updates|bump|bumps)\b/i,
  /\bdependabot\b/i,
  /\bbump(?:s|ed)? \S+ to\b/i,
  /\bbuilds? with (?:Go|Node)\b/i,
];
/** True when a bullet (markdown) is about our own work, not something a user sees. */
export const isInternal = (markdown) => INTERNAL.some((re) => re.test(lean(markdown)));

const KINDS = [
  ['short', /^in short\b/],
  ['feature', /^(what's new|what ships|added|new)\b/],
  ['fix', /^(fixed|fixes|what's fixed|bug fixes)\b/],
  ['change', /^(changed|what's changed|what changed)\b/],
  ['upgrade', /^(upgrading|upgrade|what changes for an existing install)\b/],
];
const kindOf = (heading) => {
  const h = heading.toLowerCase().replaceAll('’', "'");
  return KINDS.find(([, re]) => re.test(h))?.[0] ?? 'other';
};

/**
 * A release note as blocks: its version and title, the paragraphs and bullets under the title
 * (`intro`), and its `##` sections, each with its kind and its blocks in order. Only top-level
 * bullets count; nested ones, tables, comments and fenced code are left out. A `###` heading
 * stays inside its section.
 */
export function parseNote(markdown) {
  const lines = markdown
    .replace(/<!--[\s\S]*?-->/g, (comment) => (SKIP.test(comment) ? `\n${SKIP_LINE}\n` : ''))
    .split(/\r?\n/);
  const note = { version: null, title: null, intro: [], sections: [], skipOutside: false };
  let blocks = note.intro;
  let open = null; // the paragraph or bullet that the next line may continue
  let nested = false; // inside a nested bullet, whose lines are skipped
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      open = null;
      continue;
    }
    if (fenced) continue;
    if (!line.trim()) {
      // A blank line ends a paragraph; a bullet goes on with its indented lines.
      if (open?.type === 'paragraph') open = null;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      open = null;
      nested = false;
      if (heading[1].length === 1) {
        const m = /^WatchLog\s+v?(\d+\.\d+\.\d+)(?::\s*(.+))?$/.exec(heading[2]);
        if (m) [, note.version, note.title = null] = m;
      } else if (heading[1].length === 2) {
        const section = { heading: heading[2], kind: kindOf(heading[2]), blocks: [] };
        note.sections.push(section);
        blocks = section.blocks;
      }
      continue;
    }
    if (/^\|/.test(line)) {
      open = null;
      continue;
    }
    const section = note.sections.at(-1);
    if (line === SKIP_LINE) {
      if (section?.kind === 'short') section.notAnnounced = true;
      else note.skipOutside = true;
      open = null;
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      nested = bullet[1].length > 0;
      if (!nested) {
        open = { type: 'bullet', text: bullet[2].trim() };
        blocks.push(open);
      }
      continue;
    }
    const indented = /^\s/.test(line);
    const text = line.replace(/^\s*>\s?/, '').trim();
    if (indented && open?.type === 'bullet') {
      if (!nested) open.text += ` ${text}`;
      continue;
    }
    nested = false;
    if (open?.type === 'paragraph') open.text += ` ${text}`;
    else {
      open = { type: 'paragraph', text };
      blocks.push(open);
    }
  }
  return note;
}

/** Markdown to the text it shows: no images, links as their text, no emphasis or code marks. */
export function plain(markdown) {
  // Code spans are set aside first: their text stays as written (`performance_schema` has no
  // emphasis in it), and emphasis around one still pairs up.
  const code = [];
  const held = markdown.replace(/(`+)([^`]*)\1/g, (_, _ticks, text) => {
    code.push(text);
    return `\u0000${code.length - 1}\u0000`;
  });
  return (
    held
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
      .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, '$1')
      .replace(/(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)/g, '$1')
      .replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, '$1')
      // eslint-disable-next-line no-control-regex
      .replace(/\u0000(\d+)\u0000/g, (_, i) => code[Number(i)])
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * A post's text from markdown: `plain`, without the bracketed pointers a note carries for its
 * readers on GitHub, "([guide](…))" and "(ADR-127 to ADR-129)".
 */
export function lean(markdown) {
  return plain(markdown.replace(/\s*\((?:\s*\[[^\]]+\]\([^)]*\)\s*,?)+\)/g, ''))
    .replace(/\s*\((?:docs, )?ADR-\d+[^()]*\)/g, '')
    .replace(/\s+([.,;:])/g, '$1');
}

/** True while `text` ends inside a quotation: "…" or “…”. */
const insideQuote = (text) =>
  (text.match(/"/g) ?? []).length % 2 === 1 ||
  (text.match(/“/g) ?? []).length > (text.match(/”/g) ?? []).length;

/**
 * Sentences of a plain text. A full stop inside a version, a name or a quotation ends nothing,
 * and neither does one after "e.g.", "i.e." or "vs.".
 */
export function sentences(text) {
  const out = [];
  let from = 0;
  const end =
    /(?:\.(?=["”’')\]]*(?:\s+["“‘'(]?[A-Z0-9]|\s*$))|[!?](?=["”’')\]]*(?:\s+["“‘']?[A-Z0-9]|\s*$)))["”’')\]]*/g;
  for (let m; (m = end.exec(text));) {
    const upTo = m.index + m[0].length;
    const sentence = text.slice(from, upTo);
    if (insideQuote(sentence) || /\b(e\.g|i\.e|vs)\.$/i.test(sentence)) continue;
    out.push(sentence.trim());
    from = upTo;
  }
  const rest = text.slice(from).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/**
 * A text without the asides that stand on their own in brackets, such as "(1.12.0 was tagged
 * but never published: …)". Brackets inside a sentence stay.
 */
export function withoutAsides(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' && /(^|[.!?]["”’']?\s)$/.test(out)) {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')' && --depth === 0) break;
      }
      const after = text.slice(j + 1);
      if (j < text.length && /^[.!?]?(\s|$)/.test(after)) {
        i = j + (/^[.!?]/.test(after) ? 1 : 0);
        continue;
      }
    }
    out += text[i];
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Cut at a word, with an ellipsis, when longer than `max`. */
export function truncate(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.(–-]+$/, '')}…`;
}

/** One line of a list has no full stop or colon at its end. */
const unstopped = (s) => s.replace(/[.:]+(?=["”’')\]]*$)/, '').trim();

/**
 * A bullet as one line of at most `max` characters, by the first of these that fits: its first
 * sentence; its bold lead alone when the lead is a title of two words or more ("**A live
 * map:** every series …"); the sentence up to its last colon or semicolon; the sentence cut at
 * a word.
 */
export function bulletLine(markdown, max) {
  const first = sentences(lean(markdown))[0] ?? '';
  if (first.length <= max) return unstopped(first);
  const lead = /^\*\*(.+?)\*\*/.exec(markdown)?.[1];
  const title = lead && /[.:!?]$/.test(lead) ? unstopped(lean(lead)) : '';
  if (/\s/.test(title) && title.length <= max) return title;
  for (
    let at = max;
    (at = Math.max(first.lastIndexOf(': ', at), first.lastIndexOf('; ', at))) >= 25;
    at--
  )
    if (!insideQuote(first.slice(0, at))) return first.slice(0, at);
  return truncate(first, max);
}

const capitalized = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const stopped = (s) => (/[.!?…]["”’')\]]*$/.test(s) ? s : `${s}.`);
const bulletsOf = (blocks) => blocks.filter((b) => b.type === 'bullet').map((b) => b.text);

/**
 * The summary's sentences: the title first, then the start of the paragraph under it, for as
 * long as they fit MAX_SUMMARY together. The first is always there, cut if it must be.
 */
function summaryOf(note) {
  const title = note.title ? stopped(capitalized(lean(note.title))) : null;
  const intro = note.intro
    .filter((b) => b.type === 'paragraph')
    .map((b) => withoutAsides(lean(b.text)))
    .filter(Boolean)
    .join(' ');
  const said = (s) => title && unstopped(s).toLowerCase() === unstopped(title).toLowerCase();
  const all = [...(title ? [title] : []), ...sentences(intro).filter((s) => !said(s))].slice(0, 2);
  const out = [];
  for (const s of all) {
    if (out.length && [...out, s].join(' ').length > MAX_SUMMARY) break;
    out.push(truncate(s, MAX_SUMMARY));
  }
  return out;
}

/**
 * What the post lists, by the first of these that has bullets: the features, the fixes, the
 * changes, the bullets under the title, then the first other section that has any. Bullets
 * about our own work don't count.
 */
function listOf(note) {
  const users = (bullets) => bullets.filter((b) => !isInternal(b));
  const of = (kind) =>
    users(note.sections.filter((s) => s.kind === kind).flatMap((s) => bulletsOf(s.blocks)));
  const others = note.sections
    .filter((s) => s.kind === 'other')
    .map((s) => users(bulletsOf(s.blocks)))
    .filter((b) => b.length);
  for (const [heading, bullets] of [
    ["What's new", of('feature')],
    ['What we fixed', of('fix')],
    ['What we changed', of('change')],
    ['What we changed', users(bulletsOf(note.intro))],
    ['What we changed', others[0] ?? []],
  ])
    if (bullets.length) return { heading, bullets };
  return { heading: '', bullets: [] };
}

/**
 * The note's "## In short" (ADR-283), or null: its sentence, its bullets, whether it holds the
 * skip comment, and the heading its list gets in the post.
 */
export function inShortOf(note) {
  const section = note.sections.find((s) => s.kind === 'short');
  if (!section) return null;
  const has = (kind) => note.sections.some((s) => s.kind === kind && bulletsOf(s.blocks).length);
  return {
    sentence: lean(section.blocks.find((b) => b.type === 'paragraph')?.text ?? ''),
    bullets: bulletsOf(section.blocks),
    notAnnounced: Boolean(section.notAnnounced),
    oldMarker: section.blocks.some((b) => OLD_MARKER.test(lean(b.text))),
    heading: has('feature') ? "What's new" : has('fix') ? 'What we fixed' : 'What we changed',
  };
}

/** What a note's "## In short" breaks of the convention (ADR-283), as sentences; [] when right. */
export function inShortProblems(markdown) {
  const note = parseNote(markdown);
  const short = inShortOf(note);
  if (!short) return ['no "## In short" section'];
  const out = [];
  if (note.skipOutside) out.push(`${SKIP_MARKER} goes inside "## In short", or it skips nothing`);
  if (short.oldMarker)
    out.push(`a visible "Not announced" line no longer skips the post: write ${SKIP_MARKER}`);
  if (!short.sentence) out.push('"In short" starts with one plain sentence');
  else if (sentences(short.sentence).length > 1)
    out.push(`"In short" starts with one sentence, not ${sentences(short.sentence).length}`);
  if (
    !short.notAnnounced &&
    !short.oldMarker &&
    (short.bullets.length < 1 || short.bullets.length > MAX_IN_SHORT)
  )
    out.push(`"In short" has 1 to ${MAX_IN_SHORT} bullets, not ${short.bullets.length}`);
  for (const b of short.bullets)
    if (isInternal(b)) out.push(`"In short" is for users, not our own work: ${lean(b)}`);
  return out;
}

/** The default line, unless the note's upgrade section says there is something to know. */
function upgradeOf(note) {
  const section = note.sections.find((s) => s.kind === 'upgrade');
  const first = section?.blocks[0] ? plain(section.blocks[0].text) : '';
  if (!section || /^(nothing to do|no manual steps|upgrades need no manual steps)\b/i.test(first))
    return DEFAULT_UPGRADE;
  return `Before you upgrade: read “${plain(section.heading)}” in the release notes.`;
}

export const escapeHtml = (s) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * The post for a tag from its note: `text` (HTML, as sent), `visible` (the same without tags
 * and entities, what MAX_CHARS counts), the `buttons` row and the whole sendMessage `payload`;
 * `source` says whether it came from "In short" or the rest of the note. Bullets get shorter,
 * then the summary, until the post fits MAX_CHARS. `{ announced: false }` alone when "In short"
 * holds the skip comment.
 */
export function buildMessage(tag, markdown, { starButton = true, chatId } = {}) {
  if (!TAG.test(tag)) throw new Error(`not a release tag (vX.Y.Z): ${tag}`);
  const note = parseNote(markdown);
  const short = inShortOf(note);
  if (short?.notAnnounced) return { announced: false, source: 'in-short' };
  // "In short" is written for this: its sentence and its bullets, whole, and nothing else.
  const { heading, bullets } = short ?? listOf(note);
  const line = short ? (b, max) => truncate(unstopped(lean(b)), max) : bulletLine;
  const shown = bullets.slice(0, MAX_BULLETS);
  const more = bullets.length - shown.length;
  const upgrade = upgradeOf(note);
  const full = short?.sentence ? [truncate(stopped(short.sentence), MAX_SUMMARY)] : summaryOf(note);

  const compose = (summary, max) => {
    const parts = [{ bold: `WatchLog ${tag} is out`, before: '🚀 ' }];
    if (summary) parts.push({ lines: [summary] });
    if (shown.length)
      parts.push({
        bold: heading,
        lines: [
          ...shown.map((b) => `• ${line(b, max)}`),
          ...(more > 0 ? [`…and ${more} more`] : []),
        ],
      });
    parts.push({ lines: [upgrade] });
    const render = (text, bold) =>
      parts
        .map((p) =>
          [
            ...(p.bold ? [`${p.before ?? ''}${bold(text(p.bold))}`] : []),
            ...(p.lines ?? []).map(text),
          ].join('\n'),
        )
        .join('\n\n');
    return {
      text: render(escapeHtml, (s) => `<b>${s}</b>`),
      visible: render(
        (s) => s,
        (s) => s,
      ),
    };
  };

  // Bullets give way first, down to 90 characters; then the summary's second sentence; then
  // the bullets again, and at the very end the summary itself.
  const first = full[0] ?? '';
  const widths = (from, to) =>
    Array.from({ length: (from - to) / 10 + 1 }, (_, i) => from - i * 10);
  const tries = [
    ...widths(120, 90).map((max) => [full.join(' '), max]),
    ...widths(120, 50).map((max) => [first, max]),
    [truncate(first, 160), 50],
  ];
  let message;
  for (const [summary, max] of tries) {
    message = compose(summary, max);
    if (message.visible.length <= MAX_CHARS) break;
  }

  const buttons = [{ text: 'View release', url: `${REPO}/releases/tag/${tag}` }];
  if (starButton) buttons.push({ text: '⭐ Star on GitHub', url: REPO });
  return {
    announced: true,
    source: short ? 'in-short' : 'notes',
    ...message,
    buttons,
    payload: {
      chat_id: chatId,
      text: message.text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [buttons] },
    },
  };
}

/** TELEGRAM_STAR_BUTTON: only "false" hides the button. */
export const starButtonOn = (value) => (value ?? '').trim().toLowerCase() !== 'false';

/**
 * sendMessage. On 429 it waits the seconds Telegram names and tries again, three times at
 * most. Any other refusal throws with Telegram's own description. An error never carries the
 * token or the request's address.
 */
export async function send(payload, token, { fetchImpl = fetch, sleep, retries = 3 } = {}) {
  const wait = sleep ?? ((seconds) => new Promise((r) => setTimeout(r, seconds * 1000)));
  for (let attempt = 0; ; attempt++) {
    let status;
    let body;
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch (e) {
      // No `cause`: a fetch error can carry the request's address, which holds the token.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Telegram could not be reached (${e?.cause?.code ?? e?.name ?? 'error'})`);
    }
    if (body?.ok) return body.result;
    if (status === 429 || body?.error_code === 429) {
      const seconds = Number(body?.parameters?.retry_after) || 1;
      if (attempt < retries && seconds <= MAX_WAIT_SECONDS) {
        console.log(`Telegram asks to wait ${seconds} s (try ${attempt + 1} of ${retries})`);
        await wait(seconds);
        continue;
      }
    }
    throw new Error(`Telegram refused the message: ${body?.description ?? `HTTP ${status}`}`);
  }
}

/**
 * The command. Returns its exit code. `notesDir` and `fetchImpl` are for the tests: the notes
 * are docs/releases/ and Telegram is the real one otherwise.
 */
export async function main(
  argv,
  env,
  { notesDir = join(ROOT, 'docs', 'releases'), fetchImpl = fetch } = {},
) {
  const args = argv.filter((a) => a !== '--dry-run');
  const dryRun = args.length !== argv.length;
  const [tag] = args;
  if (args.length !== 1 || !TAG.test(tag)) {
    console.error('usage: telegram-notify.mjs vX.Y.Z [--dry-run]');
    return 2;
  }
  const file = join(notesDir, `${tag}.md`);
  if (!existsSync(file)) {
    console.error(`no release note: docs/releases/${tag}.md`);
    return 1;
  }
  const token = env.TELEGRAM_BOT_TOKEN ?? '';
  const chatId = env.TELEGRAM_CHAT_ID ?? '';
  const markdown = readFileSync(file, 'utf8');
  const message = buildMessage(tag, markdown, {
    starButton: starButtonOn(env.TELEGRAM_STAR_BUTTON),
    chatId,
  });
  if (!message.announced) {
    const why = `${tag} is not announced: its release note's "In short" has ${SKIP_MARKER}. Nothing ${dryRun ? 'would be' : 'was'} sent.`;
    console.log(
      env.GITHUB_ACTIONS === 'true' ? `::notice title=Telegram announcement::${why}` : why,
    );
    return 0;
  }
  if (dryRun) {
    if (message.source === 'notes')
      console.log('(no "## In short" in this note: the post is built from the rest of it)');
    else for (const problem of inShortProblems(markdown)) console.log(`warning: ${problem}`);
    console.log(`--- message (parse_mode HTML, ${message.visible.length} characters shown) ---`);
    console.log(message.text);
    console.log('--- buttons (one row) ---');
    for (const b of message.buttons) console.log(`[${b.text}] ${b.url}`);
    console.log('--- dry run: nothing sent ---');
    return 0;
  }
  if (!token || !chatId) {
    console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be set');
    return 1;
  }
  try {
    const sent = await send(message.payload, token, { fetchImpl });
    console.log(`announced ${tag} on Telegram (message ${sent?.message_id ?? '?'})`);
    return 0;
  } catch (e) {
    console.error(String(e?.message ?? e).replaceAll(token, '***'));
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
