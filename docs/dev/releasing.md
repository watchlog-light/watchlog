# Releasing

A release is a tag `vX.Y.Z` on `main`. The Release workflow (`.github/workflows/release.yml`)
does the rest: images, charts, server packages, signatures, the GitHub release and the Telegram
announcement. This page is the checklist. The reasons are in `docs/DECISIONS.md`: ADR-250 (the
workflow), ADR-261 (the releases index), ADR-282 (the Telegram announcement), ADR-283 (the
note's "In short"), ADR-309 (the pinned base images), ADR-351 (Security's lists) and ADR-364
(the version the docs name).

## Checklist

1. **The release commit** (`chore(release): X.Y.Z`) holds:
   - the note, `docs/releases/vX.Y.Z.md`, with its [In short](#in-short) section;
   - its entry in `docs/releases/index.json` (`node --test scripts/release/releases-index.test.mjs`
     checks it, and `scripts/release/changelog.sh` refuses a tag without it);
   - not the version the docs and templates name: it [follows the release](#the-version-the-docs-name);
   - a [Thanks](#thanks) section, when someone outside the project wrote any of it.
2. **Read the Telegram post before the tag:**
   `node scripts/release/telegram-notify.mjs vX.Y.Z --dry-run`. If it reads badly, change the
   note's In short, not the script.
3. **Pinned digests refreshed within the last two weeks** (ADR-309). The images are built on
   the base images pinned in `.github/pinned-images.txt`, which carry their security fixes only
   once the pins move. The workflow also copies the tests' images to our own registry (ADR-342). The "Refresh pinned digests" workflow must have passed in the last 14
   days, and its pull request must be merged, or there must be none open:
   `gh run list --workflow refresh-pinned-digests.yml --status success --limit 1` and
   `gh pr list --head ci/pinned-digests`. Otherwise run it
   (`gh workflow run refresh-pinned-digests.yml`) and merge its pull request first.
4. **Security's lists built again** (ADR-351, ADR-356), for the installs that aren't WatchLog Cloud: the
   holes attackers use, and where the Tor network is entered. A self-hosted WatchLog has them from its
   release, and says "couldn't look" for Tor once its list is 30 days old.
   `pnpm --filter @watchlog/backend security:lists`, about a minute. Read what changed in
   `backend/assets/security/` and commit it. A list that doesn't look right beside the last one isn't
   written, and the command says why.
5. **Push, then tag** in UTC and push the tag: `TZ=UTC git tag -a vX.Y.Z -m "WatchLog X.Y.Z"`.
   The workflow builds while CI runs on the commit and publishes nothing until CI has passed.
6. **Verify:** run the "Verify release" workflow with the version once the release is out.
7. **Name it in the docs,** once it is out, as the next commit on `main`:
   `node scripts/release/named-version.mjs set X.Y.Z`, then
   `git commit -am "docs: install X.Y.Z"`. See [below](#the-version-the-docs-name). The website
   renders `docs/site/install.md`, so it moves to that commit too.

## The version the docs name

Five files tell people which version to install, or show one as an example:

- `README.md`
- `docs/site/install.md`
- `docs/site/configuration.md`
- `.github/ISSUE_TEMPLATE/bug_report.yml`
- `.github/workflows/verify-release.yml`

The new number reaches `main` only once that release can be installed (ADR-364), so it isn't part
of the release commit. `named-version.mjs set` writes it in all five, and refuses a version whose
release isn't out. CI runs `node --test scripts/release/named-version.test.mjs`: from the first
commit after a release's tag it fails until the five files name that release, it fails when the
release commit names it too early, and it fails when a sixth file names a version to install.

## In short

Every release note starts with a short `## In short` section, right under the title (and under
a bracketed line such as "(1.12.0 was tagged but never published: …)" when there is one). It is
written for the people who use WatchLog, not for us, and it is the whole Telegram post.

- **First line:** one plain sentence on what the release means for a user. "A small fix for
  Probable cause." "Self-hosted installs now work with any database password."
- **Then 1 to 4 bullets,** each a change a user can see, in plain words. Never tests, CI,
  refactors, internal tooling or dependency updates: they stay in the sections below.
- **A release with nothing for users** (only tests, CI or internal changes) has the comment
  `<!-- telegram: skip -->` under the sentence instead of bullets. It gets no Telegram post. Being
  a comment, it shows neither on the GitHub release nor on the site's changelog. It counts only
  inside In short; the check says so when it is anywhere else, or when a note still has the old
  visible `Not announced` line (ADR-285).

```markdown
# WatchLog 1.12.4: no alert's cause comes back too late for the history

## In short

A small fix for Probable cause.

- "Has this happened before?" (Pro) no longer misses causes when several alerts fire at once.

## Fixed

- **Some alerts' causes still missed "Has this happened before?".** …
```

The sections below it (What's new, Fixed, What changes for an existing install) stay as they
were, with the details. `node --test scripts/release/telegram-notify.test.mjs`, which CI runs,
fails for a note from 1.12.4 on without an In short that keeps these rules. The notes before
1.12.4 have none and aren't backfilled.

## Thanks

A release that ships an outside contributor's work credits them in its note (ADR-307): a
`## Thanks` section at the end, one line each, with their name linked to their GitHub profile
and what they did. Leave out anyone who asked not to be named, and use the name they asked for.

```bash
git log --format='%aN <%aE>' vPREVIOUS..HEAD | sort -u    # every author since the last release
```

Anyone in that list who isn't a maintainer or a bot gets a line:

```markdown
## Thanks

- [Their Name](https://github.com/their-login) fixed the memory figure of paused containers (#123).
```

Thanks isn't part of In short, so the Telegram post doesn't change.

## Trying the pipeline

To try the pipeline without a release, push a `v0.0.0-dryrun.N` tag. It pushes and signs under
that version only, creates no GitHub release and announces nothing. Afterwards run "Release
dry-run cleanup" and delete the tag.

## Telegram announcement

When the GitHub release exists, the workflow's `telegram` job posts a short summary of it to the
project's Telegram channel, with a **View release** button and a **⭐ Star on GitHub** button.
The text is written from the release's note by `scripts/release/telegram-notify.mjs`.

The job can't fail a release. If the post doesn't go out, the run shows a warning ("Telegram
announcement not sent") and stays green; [send it again](#preview-or-send-a-post-again) when
you see it. Dry runs, any tag with a `-` and a note whose In short has `<!-- telegram: skip -->` are never
announced; the last shows a notice on the run.

### Configuration

Set in the repository's settings, under **Secrets and variables → Actions**. None of them is
written in the repository or printed in a log.

| Name                   | Kind     | What it is                                                            |
| ---------------------- | -------- | --------------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`   | secret   | The token of the bot that posts. The bot is an admin of the channel.  |
| `TELEGRAM_CHAT_ID`     | variable | The channel: its `@name` or its numeric id.                           |
| `TELEGRAM_STAR_BUTTON` | variable | Optional. `false` leaves the star button out; anything else shows it. |

`TELEGRAM_CHAT_ID` may be a secret of the same name instead; the variable wins when both are
set. With neither the token nor the channel set, as in a fork, the job says so in a notice and
sends nothing. With only one of them, the post fails and the run shows the warning.

### What the post takes from the note

- **With an In short** (every note from 1.12.4 on): its sentence is the summary and its bullets
  are the list, whole. Nothing else of the note is quoted. The list is headed "What's new" when
  the note has a What's new section, else "What we fixed".
- **Without one** (the older notes): the title after `# WatchLog X.Y.Z:` and the first sentence
  under it; the first sentence of each bullet under **What's new**, or under **Fixed** when there
  is no What's new. Bullets about our own work (a test of a page, CI's runs, a refactor, lint,
  dependency updates) are left out. Six bullets at most, then "…and N more".
- **The upgrade line,** either way: "Upgrade: pull the new images, no manual steps." when the
  note's **What changes for an existing install** (or **Upgrading**) starts with "Nothing to do"
  or "No manual steps", or when the note has no such section. Anything else there, and the post
  says "Before you upgrade: read …" with the section's name.

The whole post stays under 900 characters: long bullets are cut first, then the summary.

### Preview or send a post again

On your machine, a preview needs no token and sends nothing:

```bash
node scripts/release/telegram-notify.mjs v1.12.4 --dry-run
```

On GitHub, the "Telegram announcement" workflow (`.github/workflows/telegram-announce.yml`) does
both for any tag that has its note on `main`. Its `dry_run` input is on by default: the run
prints the exact text and buttons in its log and its summary and sends nothing.

```bash
gh workflow run telegram-announce.yml -f tag=v1.12.4                   # preview
gh workflow run telegram-announce.yml -f tag=v1.12.4 -f dry_run=false  # send
```

Or in the browser: **Actions → Telegram announcement → Run workflow**, the tag, and untick
**Only print the post** to send.

A note with `<!-- telegram: skip -->` sends nothing here either; the run says so.

Sending again posts a second message; it doesn't replace the first. Delete the old one in the
channel if both are there. When a send fails, the log has Telegram's own reason (for example
"chat not found" when the bot isn't an admin of the channel, or "Unauthorized" for a wrong
token).
