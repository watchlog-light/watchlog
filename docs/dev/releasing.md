# Releasing

A release is a tag `vX.Y.Z` on `main`. The Release workflow (`.github/workflows/release.yml`)
does the rest: images, charts, server packages, signatures, the GitHub release and the Telegram
announcement. This page is the checklist. The reasons are in `docs/DECISIONS.md`: ADR-250 (the
workflow), ADR-261 (the releases index) and ADR-282 (the Telegram announcement).

## Checklist

1. **The release commit** (`chore(release): X.Y.Z`) holds:
   - the note, `docs/releases/vX.Y.Z.md`;
   - its entry in `docs/releases/index.json` (`node --test scripts/release/releases-index.test.mjs`
     checks it, and `scripts/release/changelog.sh` refuses a tag without it);
   - the version wherever the docs and templates name it.
2. **Read the Telegram post before the tag:**
   `node scripts/release/telegram-notify.mjs vX.Y.Z --dry-run`. If it reads badly, change the
   note, not the script (see [what the post takes from the note](#what-the-post-takes-from-the-note)).
3. **Push, then tag** in UTC and push the tag: `TZ=UTC git tag -a vX.Y.Z -m "WatchLog X.Y.Z"`.
   The workflow builds while CI runs on the commit and publishes nothing until CI has passed.
4. **Verify:** run the "Verify release" workflow with the version once the release is out.

To try the pipeline without a release, push a `v0.0.0-dryrun.N` tag. It pushes and signs under
that version only, creates no GitHub release and announces nothing. Afterwards run "Release
dry-run cleanup" and delete the tag.

## Telegram announcement

When the GitHub release exists, the workflow's `telegram` job posts a short summary of it to the
project's Telegram channel, with a **View release** button and a **⭐ Star on GitHub** button.
The text is written from the release's note by `scripts/release/telegram-notify.mjs`.

The job can't fail a release. If the post doesn't go out, the run shows a warning ("Telegram
announcement not sent") and stays green; [send it again](#preview-or-send-a-post-again) when
you see it. Dry runs and any tag with a `-` are never announced.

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

- **The summary:** the title after `# WatchLog X.Y.Z:`, then the first sentence of the paragraph
  under it. A line that stands alone in brackets, such as "(1.12.0 was tagged but never
  published: …)", is left out.
- **The list:** the first sentence of each top-level bullet under **What's new**. A bold lead
  of two words or more that ends in a full stop or a colon (`**A live map:**`) is that bullet's
  title, and stands alone when the sentence is too long. A release with no **What's new** lists
  its **Fixed** bullets instead. Six bullets at most, then "…and N more".
- **The upgrade line:** "Upgrade: pull the new images, no manual steps." when the note's
  **What changes for an existing install** (or **Upgrading**) starts with "Nothing to do" or "No
  manual steps", or when the note has no such section. Anything else there, and the post says
  "Before you upgrade: read …" with the section's name.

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

Sending again posts a second message; it doesn't replace the first. Delete the old one in the
channel if both are there. When a send fails, the log has Telegram's own reason (for example
"chat not found" when the bot isn't an admin of the channel, or "Unauthorized" for a wrong
token).
