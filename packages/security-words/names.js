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

const IMAGE = /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::\d{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*$/i;

/** An image's name without its tag, in quotes; null for anything else. */
export const quotedImage = (image) =>
  typeof image === 'string' && image.length <= 253 && IMAGE.test(image) ? `'${image}'` : null;

const FILE = /^(\/[A-Za-z0-9._+][A-Za-z0-9._+-]*)+$/;
const HOME = /^((?:\/[a-z]+)?\/(?:home|homes|Users)\/)\*\*\*\//;

/** A file's path in quotes; null when it may not stand in a command, or a home's name is left out. */
export const quotedPath = (path) =>
  typeof path === 'string' && path.length <= 300 && FILE.test(path) && !/\/\.{1,2}(\/|$)/.test(path)
    ? `'${path}'`
    : null;

/** The same as a pattern of `find`, for whoever's home it is in. */
export function quotedPattern(path) {
  if (typeof path !== 'string') return null;
  const home = HOME.exec(path);
  if (!home) return quotedPath(path);
  const rest = quotedPath(path.slice(home[0].length - 1));
  return rest && `'${home[1]}*${rest.slice(1)}`;
}

/** An address in quotes; null for what isn't one. */
export const quotedAddress = (address) =>
  typeof address === 'string' && /^[0-9a-f.:]{2,45}$/i.test(address) ? `'${address}'` : null;

/** A whole port number, or null. */
export const portOf = (n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : null);
