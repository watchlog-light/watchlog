// SPDX-License-Identifier: AGPL-3.0-only
// Names in commands. Container, pod, file and user names are the attacker's to choose, so a
// command holds one only if it is plain (letters, digits, `.`, `_`, `-`, not starting with `-`,
// no two dots in a row), and in quotes. With any other name the step is shown without a command.

const PLAIN = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,252}$/;

/** Whether a name may stand in a command. */
export const isPlain = (name) =>
  typeof name === 'string' && PLAIN.test(name) && !/\.\.|^\.$/.test(name);

/** The name in quotes; null when it may not stand in a command. */
export const quoted = (name) => (isPlain(name) ? `'${name}'` : null);

/** Several names in quotes; null when one of them may not stand in a command, or there is none. */
export function quotedAll(names) {
  const all = (names ?? []).map(quoted);
  return all.length > 0 && all.every((n) => n !== null) ? all.join(' ') : null;
}

/** A whole port number, or null. */
export const portOf = (n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : null);
