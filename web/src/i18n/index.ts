// SPDX-License-Identifier: AGPL-3.0-only
import { counts, HEADLINES } from '@watchlog/cause-words';
import { SECURITY_WORDS } from '@watchlog/security-words';
import { createI18n } from 'vue-i18n';
import enFile from './en.json';
import problemsFile from './problems.json';
import securityFile from './security.json';

/**
 * The English messages: en.json (and ee/'s), with the probable-cause headlines (causes.headline.<code>)
 * from @watchlog/cause-words, the templates the notifications render too (ADR-157).
 */
/**
 * Enterprise modules' words (ee/web/<module>/messages*.json, ADR-232), found at build time like
 * their pages; none without ee/.
 */
const eeMessages = Object.values(
  import.meta.glob<{ default: Record<string, unknown> }>('../../../ee/web/*/messages*.json', {
    eager: true,
  }),
).reduce<Record<string, unknown>>((all, m) => ({ ...all, ...m.default }), {});

type Tree = { [k: string]: string | Tree };

/**
 * `b`'s words added into `a`, deeply. A word both have is a mistake (two files would fight
 * over it): it is reported, and `a`'s stays.
 */
export function mergeMessages(a: Tree, b: Tree, path = '', clashes: string[] = []): Tree {
  const out: Tree = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const here = path ? `${path}.${k}` : k;
    const mine = out[k];
    if (mine === undefined) out[k] = v;
    else if (typeof mine === 'object' && typeof v === 'object')
      out[k] = mergeMessages(mine, v, here, clashes);
    else clashes.push(here);
  }
  return out;
}

/**
 * Each application's own words (web/src/apps/<type>/en.json, docs/dev/application-page.md):
 * its page, its tabs and panels (`integrations.<type>`), and any reason, metric name or
 * default alert it adds (`integrations.reasons.<code>`, …), merged into the shared words.
 * Adding an application adds a file; nobody edits a shared section for it.
 */
export const appMessageFiles: Record<string, Tree> = Object.fromEntries(
  Object.entries(import.meta.glob<{ default: Tree }>('../apps/*/en.json', { eager: true })).map(
    ([path, m]) => [path, m.default],
  ),
);
/**
 * "It's" with the apostrophe of a printed page, as the Security page was drawn. Only between
 * letters (or after a value, "{machine}'s"), so a quote around a word or in a command stays what it is.
 */
export const typeset = <T>(words: T): T =>
  (typeof words === 'string'
    ? words.replace(/(?<=[\p{L}}])'(?=\p{L})/gu, '’')
    : Object.fromEntries(
        Object.entries(words as Record<string, unknown>).map(([k, v]) => [k, typeset(v)]),
      )) as T;

/** Words two files both define: a test keeps this empty. */
export const messageClashes: string[] = [];

const base = {
  ...eeMessages,
  ...enFile,
  causes: { ...enFile.causes, headline: HEADLINES },
  // The Problems page's own words (ADR-334).
  problems: problemsFile,
  // The Security page's own words, and what its checks say (the messages and MCP say it too).
  security: typeset({ ...securityFile, words: SECURITY_WORDS }),
} as unknown as Tree;

export const en = Object.values(appMessageFiles).reduce<Tree>(
  (all, file) => mergeMessages(all, file, '', messageClashes),
  base,
) as unknown as typeof enFile & {
  causes: typeof enFile.causes & { headline: typeof HEADLINES };
  problems: typeof problemsFile;
  security: typeof securityFile & { words: typeof SECURITY_WORDS };
  // The applications' words (apps/*/en.json): read by key, like the rest.
  integrations: typeof enFile.integrations & Record<string, Tree>;
  appPage: typeof enFile.appPage & Record<string, Tree>;
};

export type MessageSchema = typeof en;

/**
 * Called with every key a component asks for that en.json doesn't have. Tests set it
 * (test/setup.ts) so a raw key on screen fails them; in the app it stays unset and
 * vue-i18n's own warning applies.
 */
export const missingKeys: { report?: (key: string) => void } = {};

export function createAppI18n() {
  return createI18n<[MessageSchema], 'en'>({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en },
    // "{n} [[session/sessions]]": each noun follows the number before it (cause-words).
    postTranslation: (text) => (typeof text === 'string' ? counts(text) : text),
    missing: (_locale, key) => {
      missingKeys.report?.(key);
    },
  });
}
