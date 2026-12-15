// SPDX-License-Identifier: AGPL-3.0-only
// The Telegram announcement of a release (ADR-282, ADR-283, ADR-285): the post from a note's
// "In short", the skip comment, what it takes from older notes without it (and the bullets about our own
// work it leaves out), HTML escaping, the six-bullet limit, the star button, and that sending
// waits on 429 and never prints the token.
//   node --test scripts/release/telegram-notify.test.mjs
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildMessage,
  bulletLine,
  escapeHtml,
  inShortProblems,
  isInternal,
  main,
  MAX_BULLETS,
  MAX_CHARS,
  MAX_IN_SHORT,
  parseNote,
  plain,
  REPO,
  ROOT,
  send,
  sentences,
  SKIP_MARKER,
  starButtonOn,
  withoutAsides,
} from './telegram-notify.mjs';

const script = join(ROOT, 'scripts', 'release', 'telegram-notify.mjs');
const releases = join(ROOT, 'docs', 'releases');
const note = (tag) => readFileSync(join(releases, `${tag}.md`), 'utf8');
const post = (tag, options) => buildMessage(tag, note(tag), options);
const bullets = (message) => message.visible.split('\n').filter((l) => l.startsWith('• '));

/** A note in the notes' own shape, with `n` features and `m` fixes. */
const made = (n, m, { title = 'a made-up release', upgrade = '- Nothing to do.' } = {}) =>
  [
    '<!-- Release highlights, printed above the commit list by scripts/release/changelog.sh. -->',
    '',
    `# WatchLog 9.9.9: ${title}`,
    '',
    ...(n ? ["## What's new", ''] : []),
    ...Array.from({ length: n }, (_, i) => `- **Feature ${i + 1}.** It does a thing.`),
    '',
    '## What changes for an existing install',
    '',
    upgrade,
    '',
    ...(m ? ['## Fixed', ''] : []),
    ...Array.from({ length: m }, (_, i) => `- Fix ${i + 1} no longer breaks.`),
  ].join('\n');

test('v1.12.4: the post is its "In short", whole, and nothing else of the note', () => {
  const message = post('v1.12.4');
  assert.equal(message.source, 'in-short');
  assert.equal(
    message.text,
    [
      '🚀 <b>WatchLog v1.12.4 is out</b>',
      '',
      'A small fix for Probable cause.',
      '',
      '<b>What we fixed</b>',
      '• "Has this happened before?" (Pro) no longer misses causes when several alerts fire at once',
      '',
      'Upgrade: pull the new images, no manual steps.',
    ].join('\n'),
  );
  // Neither the title nor the notes' own fixes (one of them about tests) are quoted.
  assert.doesNotMatch(message.visible, /too late for the history|tests|RabbitMQ/);
  assert.deepEqual(message.buttons, [
    { text: 'View release', url: `${REPO}/releases/tag/v1.12.4` },
    { text: '⭐ Star on GitHub', url: REPO },
  ]);
});

/** A note with "In short" in the notes' shape: its lines, then what follows it. */
const short = (lines, rest = ['## Fixed', '', '- A long fix that the post never quotes.']) =>
  [
    '<!-- Release highlights, printed above the commit list by scripts/release/changelog.sh. -->',
    '',
    '# WatchLog 9.9.9: a title the post never quotes',
    '',
    '(9.9.8 was tagged but never published.)',
    '',
    '## In short',
    '',
    ...lines,
    '',
    ...rest,
  ].join('\n');

test('"In short": its sentence and bullets, whole; the heading from what the release has', () => {
  const fix = buildMessage(
    'v9.9.9',
    short([
      'Self-hosted installs now work with **any** database password.',
      '',
      '- A password with `&`, `<` or `>` in it [works](https://example.com/docs), the setup screen',
      '  included. The second sentence of a bullet stays too.',
      '- Upgrade by pulling the new images.',
    ]),
  );
  assert.equal(fix.source, 'in-short');
  assert.equal(
    fix.text,
    [
      '🚀 <b>WatchLog v9.9.9 is out</b>',
      '',
      'Self-hosted installs now work with any database password.',
      '',
      '<b>What we fixed</b>',
      '• A password with &amp;, &lt; or &gt; in it works, the setup screen included. The second sentence of a bullet stays too',
      '• Upgrade by pulling the new images',
      '',
      'Upgrade: pull the new images, no manual steps.',
    ].join('\n'),
  );
  assert.doesNotMatch(fix.visible, /title the post never quotes|never published|long fix/);

  // A release with features heads the same bullets "What's new"; the upgrade line still
  // follows the note's upgrade section.
  const feature = buildMessage(
    'v9.9.9',
    short(
      ['Problems get a page of their own.', '', '- A Problems page.', '- A fix to the map.'],
      [
        "## What's new",
        '',
        '- **Problems.** A page.',
        '',
        '## What changes for an existing install',
        '',
        '- Set the new value first.',
      ],
    ),
  );
  assert.match(feature.text, /<b>What's new<\/b>\n• A Problems page\n• A fix to the map\n\n/);
  assert.match(
    feature.visible,
    /\nBefore you upgrade: read “What changes for an existing install”/,
  );

  // "In short" without bullets lists nothing, rather than reaching into the rest of the note.
  const bare = buildMessage('v9.9.9', short(['Nothing you will see changes.']));
  assert.equal(bullets(bare).length, 0);
  assert.doesNotMatch(bare.visible, /What we fixed|long fix/);
});

test('<!-- telegram: skip --> in "In short": no post; elsewhere, or the old visible line, the check says so', () => {
  assert.equal(SKIP_MARKER, '<!-- telegram: skip -->');
  for (const marker of [
    '<!-- telegram: skip -->',
    '<!--telegram:skip-->',
    '<!-- Telegram: Skip -->',
    'Only our own tests change. <!-- telegram: skip -->',
  ])
    assert.deepEqual(
      buildMessage('v9.9.9', short(['Only our own tests change.', '', marker])),
      { announced: false, source: 'in-short' },
      marker,
    );
  assert.deepEqual(
    inShortProblems(short(['Only our own tests change.', '', '<!-- telegram: skip -->'])),
    [],
  );

  // Other comments skip nothing, and the marker skips only from "In short": anywhere else the
  // check says where it goes.
  for (const comment of ['<!-- telegram skip later -->', '<!-- skip -->'])
    assert.equal(
      buildMessage('v9.9.9', short(['A fix.', '', comment, '- One.'])).announced,
      true,
      comment,
    );
  const misplaced = short(['A fix.', '', '- One.'], ['## Fixed', '', '<!-- telegram: skip -->']);
  assert.equal(buildMessage('v9.9.9', misplaced).announced, true);
  assert.deepEqual(inShortProblems(misplaced), [
    '<!-- telegram: skip --> goes inside "## In short", or it skips nothing',
  ]);

  // The visible line it replaced no longer skips; the check names the comment instead.
  for (const old of ['Not announced', 'Not announced.', '- not announced']) {
    const note = short(['Only our own tests change.', '', old]);
    assert.notEqual(buildMessage('v9.9.9', note).announced, false, old);
    assert.deepEqual(
      inShortProblems(note),
      ['a visible "Not announced" line no longer skips the post: write <!-- telegram: skip -->'],
      old,
    );
  }
  assert.deepEqual(
    inShortProblems(short(['This release is not announced anywhere else.', '', '- One.'])),
    [],
  );
});

test("the skip comment is not in the GitHub release's text", () => {
  // The GitHub release's body: changelog.sh's highlights, which drop comment lines.
  const sh = readFileSync(join(ROOT, 'scripts', 'release', 'changelog.sh'), 'utf8');
  const sed = /sed (-e '[^']+' -e '[^']+') "docs\/releases\/\$tag\.md"/.exec(sh);
  assert.ok(sed, 'changelog.sh prints the note through sed');
  const note = short(
    ['Only our own tests change.', '', '<!-- telegram: skip -->'],
    ['## Fixed', '', '- One.'],
  );
  const printed = spawnSync('sh', ['-c', `sed ${sed[1]}`], { input: note, encoding: 'utf8' });
  assert.equal(printed.status, 0, printed.stderr);
  assert.doesNotMatch(printed.stdout, /telegram|<!--/);
  assert.match(printed.stdout, /## In short\n\nOnly our own tests change\.\n/);
});

test('without "In short", bullets about our own work are left out', () => {
  // v1.12.4's notes without their "In short": the RabbitMQ and Redis tests go.
  const withoutShort = note('v1.12.4').replace(/## In short[\s\S]*?(?=## Fixed)/, '');
  const old = buildMessage('v1.12.4', withoutShort);
  assert.equal(old.source, 'notes');
  assert.deepEqual(bullets(old), [
    '• Some alerts\' causes still missed "Has this happened before?"',
  ]);
  assert.equal(old.visible.split('\n')[2], "No alert's cause comes back too late for the history.");
  // v1.6.3's minimatch update and v1.12.1's Go toolchain are not listed either.
  assert.doesNotMatch(post('v1.6.3').visible, /minimatch|Dependencies/);
  for (const internal of [
    'A test of the PostgreSQL page compared two requests made at slightly different times.',
    'A backend test that depended on a few seconds of timing.',
    "**The release checks CI's runs itself.** It waits.",
    'Refactored the alert worker.',
    'The lint step runs on scripts too.',
    '**Dependencies:** minimatch 11.0.7, for GHSA-cf2h-pxjq-68xw.',
    'Dependency updates for the open advisories: ws 8.23.',
    'Bumped vite to 8.1.',
    'The agent and the integrations collector build with Go 1.27.5.',
  ])
    assert.equal(isInternal(internal), true, internal);
  // The same words, for users.
  for (const user of [
    'Connecting: WatchLog writes the command that creates a read-only user and tests the login before you save.',
    '**Test against an address.** The form reads one device before anything is saved.',
    '**Change events from outside.** `POST /api/v1/events` from CI or a script: a deploy.',
    'Service map destinations right after an agent starts, before it had the dependency map.',
  ])
    assert.equal(isInternal(user), false, user);
  const fixes = buildMessage(
    'v9.9.9',
    made(0, 2).replace(
      '## Fixed\n',
      '## Fixed\n\n- Two tests of the Redis page now read one clock.\n',
    ),
  );
  assert.deepEqual(bullets(fixes), ['• Fix 1 no longer breaks', '• Fix 2 no longer breaks']);
});

test('every note from 1.12.4 on has an "In short" that keeps the convention', () => {
  const newer = (v) => {
    const [a, b, c] = v.split('.').map(Number);
    return a > 1 || (a === 1 && (b > 12 || (b === 12 && c >= 4)));
  };
  const tags = readdirSync(releases)
    .map((f) => /^v(\d+\.\d+\.\d+)\.md$/.exec(f)?.[1])
    .filter((v) => v && newer(v));
  assert.ok(tags.includes('1.12.4'));
  for (const v of tags) assert.deepEqual(inShortProblems(note(`v${v}`)), [], `v${v}.md`);
  // What the check catches.
  const found = (lines) => inShortProblems(short(lines)).join('\n');
  assert.match(inShortProblems(made(1, 0)).join(), /no "## In short"/);
  assert.match(found(['- Only a bullet.']), /starts with one plain sentence/);
  assert.match(found(['One. Two.', '', '- A.']), /one sentence, not 2/);
  assert.match(found(['A fix.']), new RegExp(`1 to ${MAX_IN_SHORT} bullets, not 0`));
  assert.match(found(['A fix.', '', '- A.', '- B.', '- C.', '- D.', '- E.']), /not 5/);
  assert.match(found(['A fix.', '', '- Two tests of the Redis page read one clock.']), /for users/);
});

test('a feature release (v1.12.1): features only, six of seven, the aside left out', () => {
  const message = post('v1.12.1');
  const lines = message.visible.split('\n');
  assert.equal(lines[0], '🚀 WatchLog v1.12.1 is out');
  // "(1.12.0 was tagged but never published: …)" stands under the title; it is no summary.
  assert.equal(lines[2], 'Know why it broke, at a glance.');
  assert.equal(lines[4], "What's new");
  assert.deepEqual(bullets(message).slice(0, 3), [
    '• Probable cause, drawn as a chain',
    '• What we checked, always in view',
    "• The alert page puts the alert's chart in the same card, under the chain",
  ]);
  assert.equal(bullets(message).length, MAX_BULLETS);
  assert.ok(lines.includes('…and 1 more'));
  // The release has fixes too ("We checked 1 things"); a release with features lists none.
  assert.doesNotMatch(message.visible, /We checked 1 things|What we fixed/);
  assert.equal(lines.at(-1), 'Upgrade: pull the new images, no manual steps.');
});

test('the upgrade line gives way when the note has something to say (v1.8.0, v1.5.0)', () => {
  assert.equal(
    post('v1.8.0').visible.split('\n').at(-1),
    'Before you upgrade: read “What changes for an existing install” in the release notes.',
  );
  assert.equal(
    post('v1.5.0').visible.split('\n').at(-1),
    'Before you upgrade: read “Upgrading” in the release notes.',
  );
  // "Nothing to do. …" and "No manual steps. …" keep the default line, whatever follows.
  for (const tag of ['v1.11.0', 'v0.14.0'])
    assert.match(post(tag).visible, /\nUpgrade: pull the new images, no manual steps\.$/);
});

test('older shapes: bullets under the title (v0.16.1), a paragraph as the summary (v0.9.5)', () => {
  const small = post('v0.16.1').visible.split('\n');
  assert.equal(small[2], 'Two fixes to network devices (0.16.0).');
  assert.equal(small[4], 'What we changed');
  assert.equal(bullets(post('v0.16.1')).length, 2);
  const cloud = post('v0.9.5');
  assert.equal(
    cloud.visible.split('\n')[2],
    'WatchLog Cloud no longer says Pro is free when it isn\'t. Billing is live on WatchLog Cloud, but several messages still offered "Pro, free during the beta".',
  );
  // A full stop inside a quotation ends no sentence, and bold around a code span is removed.
  assert.ok(
    bullets(cloud).some((l) =>
      l.startsWith('• The plan page showed "WatchLog Cloud is in beta. Pro is'),
    ),
  );
  assert.ok(
    bullets(cloud).some((l) => l.startsWith("• The API's plan-limit refusals (409 and 402) say")),
  );
});

test('every release note gives a post that fits, with no markdown left in it', () => {
  const tags = readdirSync(releases)
    .map((f) => /^(v\d+\.\d+\.\d+)\.md$/.exec(f)?.[1])
    .filter(Boolean);
  assert.ok(tags.length > 80);
  for (const tag of tags) {
    const message = post(tag);
    // A note whose In short has the skip comment gives no post (ADR-285).
    if (message.announced === false) {
      assert.match(note(tag), /## In short[\s\S]*<!-- telegram: skip -->/, `${tag} skips`);
      continue;
    }
    const lines = message.visible.split('\n');
    assert.equal(parseNote(note(tag)).version, tag.slice(1), `${tag}'s version`);
    assert.equal(lines[0], `🚀 WatchLog ${tag} is out`);
    assert.ok(lines[2].length >= 10, `${tag} has a summary`);
    assert.ok(message.visible.length <= MAX_CHARS, `${tag}: ${message.visible.length} characters`);
    const listed = bullets(message);
    assert.ok(
      listed.length >= 1 && listed.length <= MAX_BULLETS,
      `${tag}: ${listed.length} bullets`,
    );
    for (const line of listed) assert.ok(line.length <= 122, `${tag}: ${line}`);
    assert.doesNotMatch(message.visible, /\*\*|\]\(|`|<!--|\n#|\n\n\n/, tag);
    assert.match(lines.at(-1), /^(Upgrade: pull the new images|Before you upgrade: read “)/, tag);
    // The only tags are the two headings' <b>; everything else is escaped.
    assert.deepEqual(
      [...new Set(message.text.match(/<[^>]*>/g))].sort(),
      listed.length ? ['</b>', '<b>'] : [],
      tag,
    );
  }
});

test('HTML: &, < and > are escaped, in the summary and in the bullets', () => {
  assert.equal(escapeHtml('a < b && c > d'), 'a &lt; b &amp;&amp; c &gt; d');
  const message = buildMessage(
    'v9.9.9',
    [
      '# WatchLog 9.9.9: R&D <b>bold</b> claims',
      '',
      'Pro is free until <date> & no later.',
      '',
      "## What's new",
      '',
      '- **Limits:** a rule fires when `value > 0.25 && value < 1`.',
      '- A [link & more](https://example.com/?a=1&b=2) keeps its text, <script>alert(1)</script> too.',
    ].join('\n'),
  );
  assert.equal(
    message.text,
    [
      '🚀 <b>WatchLog v9.9.9 is out</b>',
      '',
      'R&amp;D &lt;b&gt;bold&lt;/b&gt; claims. Pro is free until &lt;date&gt; &amp; no later.',
      '',
      "<b>What's new</b>",
      '• Limits: a rule fires when value &gt; 0.25 &amp;&amp; value &lt; 1',
      '• A link &amp; more keeps its text, &lt;script&gt;alert(1)&lt;/script&gt; too',
      '',
      'Upgrade: pull the new images, no manual steps.',
    ].join('\n'),
  );
  assert.match(message.visible, /R&D <b>bold<\/b> claims\. Pro is free until <date> & no later\./);
  assert.equal(message.payload.text, message.text);
});

test('six bullets at most, then "…and N more"', () => {
  const nine = buildMessage('v9.9.9', made(9, 0));
  assert.deepEqual(
    bullets(nine),
    [1, 2, 3, 4, 5, 6].map((i) => `• Feature ${i}`),
  );
  assert.ok(nine.visible.includes('• Feature 6\n…and 3 more\n\nUpgrade:'));
  const six = buildMessage('v9.9.9', made(6, 0));
  assert.equal(bullets(six).length, 6);
  assert.doesNotMatch(six.visible, /more/);
  assert.ok(buildMessage('v9.9.9', made(7, 0)).visible.includes('…and 1 more'));
});

test('fixes are listed only when the release has no features', () => {
  const both = buildMessage('v9.9.9', made(2, 3));
  assert.match(both.text, /<b>What's new<\/b>\n• Feature 1\n• Feature 2\n\n/);
  assert.doesNotMatch(both.visible, /Fix \d|What we fixed/);
  const fixes = buildMessage('v9.9.9', made(0, 8));
  assert.match(fixes.text, /<b>What we fixed<\/b>\n• Fix 1 no longer breaks\n/);
  assert.equal(bullets(fixes).length, 6);
  assert.ok(fixes.visible.includes('…and 2 more'));
});

test('a long note is cut to fit: bullets first, then the summary', () => {
  const long = (i) =>
    `- The ${i}th thing ${'reads every series of every workload and every server it can find, '.repeat(4)}at last.`;
  const markdown = [
    '# WatchLog 9.9.9: a long one',
    '',
    `${'A first sentence that goes on about the release for a good while longer than most. '.repeat(2)}And a third.`,
    '',
    "## What's new",
    '',
    ...[1, 2, 3, 4, 5, 6, 7].map(long),
  ].join('\n');
  const message = buildMessage('v9.9.9', markdown);
  assert.ok(message.visible.length <= MAX_CHARS);
  assert.equal(bullets(message).length, 6);
  for (const line of bullets(message)) assert.match(line, /^• The \dth thing reads every .*…$/);
  assert.equal(
    message.visible.split('\n')[2],
    'A long one. A first sentence that goes on about the release for a good while longer than most.',
  );
});

test('the star button: on by default, hidden only by TELEGRAM_STAR_BUTTON=false', () => {
  for (const value of [undefined, '', 'true', 'yes', '0']) assert.equal(starButtonOn(value), true);
  for (const value of ['false', 'FALSE', ' false\n']) assert.equal(starButtonOn(value), false);
  const on = buildMessage('v9.9.9', made(1, 0), { chatId: '@a_channel' });
  assert.deepEqual(on.payload.reply_markup, {
    inline_keyboard: [
      [
        {
          text: 'View release',
          url: 'https://github.com/watchlog-light/watchlog/releases/tag/v9.9.9',
        },
        { text: '⭐ Star on GitHub', url: 'https://github.com/watchlog-light/watchlog' },
      ],
    ],
  });
  assert.equal(on.payload.chat_id, '@a_channel');
  assert.equal(on.payload.parse_mode, 'HTML');
  assert.deepEqual(on.payload.link_preview_options, { is_disabled: true });
  const off = buildMessage('v9.9.9', made(1, 0), { starButton: false });
  assert.deepEqual(off.payload.reply_markup.inline_keyboard, [
    [
      {
        text: 'View release',
        url: 'https://github.com/watchlog-light/watchlog/releases/tag/v9.9.9',
      },
    ],
  ]);
});

test('markdown becomes its text: links, images, code, emphasis, asides', () => {
  assert.equal(
    plain(
      'See [the **guide**](https://example.com/a_b) ![shot](a.png)and `pm.max_children`, _really_.',
    ),
    'See the guide and pm.max_children, really.',
  );
  assert.equal(
    plain('`performance_schema` and `a_b_c` keep their underscores'),
    'performance_schema and a_b_c keep their underscores',
  );
  assert.equal(
    withoutAsides(
      '(1.12.0 was tagged (twice) but never published.) It ships (at last) today. (More later.)',
    ),
    'It ships (at last) today.',
  );
  assert.deepEqual(
    sentences('Go 1.27.5 and x/net v0.64.0 are in. It said "No. Never." once. Done?'),
    ['Go 1.27.5 and x/net v0.64.0 are in.', 'It said "No. Never." once.', 'Done?'],
  );
  assert.equal(
    bulletLine(
      '**Your metrics** ([docs](https://example.com), [ADR-236](https://example.com)). More.',
      120,
    ),
    'Your metrics',
  );
  const parsed = parseNote(
    [
      '# WatchLog 1.2.3',
      '',
      'Intro.',
      '',
      '## Fixed',
      '',
      '- one',
      '  goes on',
      '  - nested',
      '',
      '```bash',
      '- not a bullet',
      '```',
      '',
      '| a | b |',
      '',
      '- two',
    ].join('\n'),
  );
  assert.equal(parsed.title, null);
  assert.deepEqual(parsed.sections[0].blocks, [
    { type: 'bullet', text: 'one goes on' },
    { type: 'bullet', text: 'two' },
  ]);
  assert.throws(() => buildMessage('v1.2', made(1, 0)), /not a release tag/);
  assert.throws(() => buildMessage('v1.2.3-rc.1', made(1, 0)), /not a release tag/);
});

const TOKEN = '123456:not-a-real-token';
const answer = (status, body) => ({ status, json: async () => body });

test('sending: a 429 waits the seconds Telegram names, three times at most', async () => {
  const waits = [];
  const calls = [];
  const busy = answer(429, {
    ok: false,
    error_code: 429,
    description: 'Too Many Requests: retry after 7',
    parameters: { retry_after: 7 },
  });
  const replies = [busy, busy, answer(200, { ok: true, result: { message_id: 42 } })];
  const sent = await send({ chat_id: '@a_channel', text: 'x' }, TOKEN, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return replies.shift();
    },
    sleep: async (s) => waits.push(s),
  });
  assert.equal(sent.message_id, 42);
  assert.deepEqual(waits, [7, 7]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { chat_id: '@a_channel', text: 'x' });

  let tries = 0;
  await assert.rejects(
    send({}, TOKEN, { fetchImpl: async () => (tries++, busy), sleep: async () => {} }),
    /^Error: Telegram refused the message: Too Many Requests: retry after 7$/,
  );
  assert.equal(tries, 4); // the first try and three more

  // A wait too long for a release run ends at once.
  tries = 0;
  await assert.rejects(
    send({}, TOKEN, {
      fetchImpl: async () => (
        tries++,
        answer(429, {
          ok: false,
          description: 'Too Many Requests: retry after 3600',
          parameters: { retry_after: 3600 },
        })
      ),
      sleep: async () => assert.fail('must not wait an hour'),
    }),
    /retry after 3600/,
  );
  assert.equal(tries, 1);
});

test("sending: a refusal gives Telegram's description, never the token or the address", async () => {
  const errors = [];
  for (const fetchImpl of [
    async () =>
      answer(400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' }),
    async () => answer(502, null),
    async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(
          new Error(`connect to https://api.telegram.org/bot${TOKEN}/sendMessage`),
          { code: 'ECONNRESET' },
        ),
      });
    },
  ]) {
    const error = await send({}, TOKEN, { fetchImpl, sleep: async () => {} }).catch((e) => e);
    assert.ok(error instanceof Error);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(`${error.stack}`, /not-a-real-token|api\.telegram\.org/);
    errors.push(error.message);
  }
  assert.deepEqual(errors, [
    'Telegram refused the message: Bad Request: chat not found',
    'Telegram refused the message: HTTP 502',
    'Telegram could not be reached (ECONNRESET)',
  ]);
});

test('the command: --dry-run prints the post and needs no configuration', () => {
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
  const dry = run(['v1.12.4', '--dry-run'], {
    TELEGRAM_STAR_BUTTON: 'false',
    TELEGRAM_CHAT_ID: '@a_channel',
  });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(dry.stdout.includes(post('v1.12.4').text));
  assert.match(
    dry.stdout,
    /\[View release\] https:\/\/github\.com\/watchlog-light\/watchlog\/releases\/tag\/v1\.12\.4\n/,
  );
  assert.doesNotMatch(dry.stdout, /Star on GitHub|@a_channel/);
  assert.match(dry.stdout, /dry run: nothing sent/);
  assert.match(run(['--dry-run', 'v1.12.4']).stdout, /Star on GitHub/);

  // Without --dry-run and without its configuration it sends nothing and says why.
  const unset = run(['v1.12.4']);
  assert.equal(unset.status, 1);
  assert.match(unset.stderr, /TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be set/);
  assert.equal(run(['v99.0.0', '--dry-run']).status, 1);
  for (const bad of [[], ['1.12.4'], ['v1.12.4-rc.1'], ['../v1.12.4'], ['v1.12.4', 'v1.12.3']])
    assert.equal(run([...bad, '--dry-run']).status, 2, bad.join(' '));
});

test('the command: a note with the skip comment sends nothing, with a notice in Actions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'telegram-notify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'v9.9.9.md'),
    short(['Only our own tests change.', '', '<!-- telegram: skip -->']),
  );
  writeFileSync(join(dir, 'v9.9.8.md'), short(['A fix for you.', '', '- One fix.']));
  const printed = [];
  t.mock.method(console, 'log', (line) => printed.push(line));
  t.mock.method(console, 'error', (line) => printed.push(line));
  let calls = 0;
  const fetchImpl = async () => (calls++, answer(200, { ok: true, result: { message_id: 7 } }));
  const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '@a_channel', GITHUB_ACTIONS: 'true' };

  assert.equal(await main(['v9.9.9'], env, { notesDir: dir, fetchImpl }), 0);
  assert.equal(calls, 0);
  assert.deepEqual(printed, [
    '::notice title=Telegram announcement::v9.9.9 is not announced: its release note\'s "In short" has <!-- telegram: skip -->. Nothing was sent.',
  ]);
  printed.length = 0;
  assert.equal(await main(['v9.9.9', '--dry-run'], {}, { notesDir: dir, fetchImpl }), 0);
  assert.deepEqual(printed, [
    'v9.9.9 is not announced: its release note\'s "In short" has <!-- telegram: skip -->. Nothing would be sent.',
  ]);

  // An announced note through the same path is sent, once.
  printed.length = 0;
  assert.equal(await main(['v9.9.8'], env, { notesDir: dir, fetchImpl }), 0);
  assert.equal(calls, 1);
  assert.deepEqual(printed, ['announced v9.9.8 on Telegram (message 7)']);
});
