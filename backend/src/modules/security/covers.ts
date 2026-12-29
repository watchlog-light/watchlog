// SPDX-License-Identifier: AGPL-3.0-only
// What an answer to a finding covers (SPEC §4.20, ADR-352): `about` is what it was asked about,
// and what is kept in security_expected is worked out here, for ours.ts, which writes it, and
// incidents.ts, which has to know what was said.

/** `ours`: it is theirs, or on purpose. `done`: it wasn't, and it has been dealt with. */
export type How = 'ours' | 'done';

/** What is about one event only: a login, or what a program did, at its time. */
const ONCE = /^(guessed|past) /;

/**
 * What wasn't ours and has been dealt with is answered by itself: nothing about it becomes
 * normal. Of a login that got in by guessing, what that stranger did before the answer is part
 * of it.
 */
export const covers = (about: string[], how: How) =>
  how === 'ours'
    ? about
    : about.map((a) =>
        ONCE.test(a) ? a : /^login /.test(a) ? a.replace(/^login /, 'bad ') : `not ${a}`,
      );
export const uncovered = (about: string[], how: string) =>
  how === 'ours' ? about : about.map((a) => a.replace(/^bad /, 'login ').replace(/^not /, ''));

/** Whether somebody said this of everything a finding is about. */
export const said = (about: string[], how: How, expected: { has(about: string): boolean }) =>
  about.length > 0 && covers(about, how).every((a) => expected.has(a));
