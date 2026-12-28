// SPDX-License-Identifier: AGPL-3.0-only
// Phrases to text. The dashboard passes vue-i18n's `t` and its own dates; the backend a
// renderer of the same templates and UTC.
import { SECURITY_WORDS } from './words.js';

/** The template of a phrase's key ("title.redis_open"); undefined for an unknown one. */
export function templateOf(key) {
  const dot = key.indexOf('.');
  return SECURITY_WORDS[key.slice(0, dot)]?.[key.slice(dot + 1)];
}

/**
 * A phrase as text. `render(key, values)` fills a template; `dates.at(iso)` writes a moment and
 * `dates.date(iso)` a day.
 */
export function sayPhrase(phrase, render, dates) {
  if (typeof phrase !== 'object' || phrase === null) return String(phrase ?? '');
  if ('at' in phrase) return dates.at(phrase.at);
  if ('date' in phrase) return dates.date(phrase.date);
  const values = Object.fromEntries(
    Object.entries(phrase.values ?? {}).map(([k, v]) => [
      k,
      typeof v === 'object' && v !== null ? sayPhrase(v, render, dates) : v,
    ]),
  );
  return render(phrase.key, values);
}

/** Phrases as sentences on one line; "On web-1" gets its full stop here. */
export const sayLine = (phrases, render, dates) =>
  phrases
    .map((x) => sayPhrase(x, render, dates))
    .map((text) => (/[.?!]$/.test(text) ? text : `${text}.`))
    .join(' ');
