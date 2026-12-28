# @watchlog/security-words

The checks of the Security page and everything said about them (SPEC §4.20), in one place for the
dashboard (`web/`), the backend's messages, MCP and the docs.

- `catalog.js`: the checks, with their area, their level and the sides they have a form on. **Every
  count is computed from it.** A check that isn't released isn't here.
- `words.js`: the templates, in the part of vue-i18n's format that `cause-words` renders too.
- `rows.js`: findings (codes and facts, as the backend stores them) to the page's rows: "SSH accepts
  passwords. On all 3 servers. Allow only keys."
- `steps.js`: "How to fix it": sentences and commands. A command here was run in the lab, and the
  agent then saw the change.
- `names.js`: which names may stand in a command. Container, pod and file names are the attacker's to
  choose: only plain ones (letters, digits, `.`, `_`, `-`, not starting with `-`) go in, quoted;
  otherwise the step stays words.
- `render.js`: phrases to text. The dashboard passes vue-i18n's `t`, the backend `renderTemplate`;
  `web/test/security-words.test.ts` checks that both give the same sentences.

Plain JavaScript without dependencies, so the backend image runs it without a build step.
