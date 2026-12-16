// SPDX-License-Identifier: AGPL-3.0-only
// The domain rules of Measurements (ADR-296), from the Public Suffix List (tldts, with its
// private section: a page on foo.github.io is foo.github.io's, not GitHub's):
//   - one measurement per registrable domain, ever: the domain of the address measured;
//   - a claim by email needs an address at that same registrable domain, never one whose
//     domain is a public suffix (co.uk) or a public email provider's;
//   - a domain whose owner used the opt-out on /uptime-checks/ (uptime_blocked_hosts, any host
//     under it) can't be measured at all.
import { isIP } from 'node:net';
import { getDomain, getPublicSuffix } from 'tldts';

const OPTS = { allowPrivateDomains: true } as const;

/** The registrable domain of a host name (lower case), or null: an IP, a suffix, no TLD. */
export function registrableDomain(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (!h || isIP(h.replace(/^\[|\]$/g, ''))) return null;
  const d = getDomain(h, OPTS);
  return d && d.includes('.') ? d : null;
}

/** True when the name itself is a public suffix (co.uk, github.io): no one owns it alone. */
export function isPublicSuffix(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/\.$/, '');
  return !!n && getPublicSuffix(n, OPTS) === n;
}

/**
 * Public email providers: an address there proves nothing about a company. Their registrable
 * domains; an address at a subdomain of one counts too.
 */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'hotmail.fr',
  'hotmail.de',
  'live.com',
  'live.co.uk',
  'msn.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.fr',
  'yahoo.de',
  'yahoo.co.jp',
  'ymail.com',
  'rocketmail.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
  'tutanota.com',
  'tutanota.de',
  'tuta.io',
  'tuta.com',
  'gmx.com',
  'gmx.net',
  'gmx.de',
  'web.de',
  'mail.com',
  'email.com',
  'zoho.com',
  'zohomail.com',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  'inbox.ru',
  'bk.ru',
  'list.ru',
  'rambler.ru',
  'fastmail.com',
  'fastmail.fm',
  'hey.com',
  'hushmail.com',
  'mailbox.org',
  'posteo.de',
  'disroot.org',
  'qq.com',
  '163.com',
  '126.com',
  'sina.com',
  'naver.com',
  'daum.net',
  'hanmail.net',
  'libero.it',
  'virgilio.it',
  'orange.fr',
  'free.fr',
  'laposte.net',
  'sfr.fr',
  't-online.de',
  'freenet.de',
  'seznam.cz',
  'wp.pl',
  'o2.pl',
  'interia.pl',
  'rediffmail.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
  'cox.net',
  'btinternet.com',
  'sky.com',
  'shaw.ca',
  'rogers.com',
  'bigpond.com',
  'optusnet.com.au',
  'skynet.be',
  'telenet.be',
  'ziggo.nl',
  'kpnmail.nl',
  'bluewin.ch',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'gmx.at',
  'gmx.ch',
]);

export function isPublicEmailDomain(domain: string): boolean {
  const d = registrableDomain(domain) ?? domain.toLowerCase();
  return PUBLIC_EMAIL_DOMAINS.has(d);
}

/** Why an address can't prove `domain`, in plain words, or null when it can. */
export function emailRefusal(email: string, domain: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return 'Enter an email address.';
  const host = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (isPublicSuffix(host)) return `${host} is a public suffix, not a company's domain.`;
  if (isPublicEmailDomain(host)) {
    return `Addresses at ${registrableDomain(host) ?? host} are a public email service's: use an address at ${domain}.`;
  }
  if (registrableDomain(host) !== domain) {
    return `Use an address at ${domain}: addresses at other domains don't count.`;
  }
  return null;
}

/** True when a host is the domain or a name under it. */
export function isUnder(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  return h === domain || h.endsWith(`.${domain}`);
}
