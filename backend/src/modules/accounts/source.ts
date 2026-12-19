// SPDX-License-Identifier: AGPL-3.0-only
// Where a Cloud sign-up came from (ADR-311), kept in users.signup_source with how the account
// was made: the referring page's host and path (never its query string or fragment), the
// site page the sign-up button was on, and utm_source if the link had one. First-party only:
// the page reads them from its own address and document.referrer; nothing is stored in the
// browser. And the `disposable` flag: a maintained list of throwaway-address domains, a flag
// for the Cloud admin's Paths only (the short list in checks.ts is the one that refuses).
import { readFileSync } from 'node:fs';
import { Type, type Static } from 'typebox';
import { isDisposable } from './checks.js';

/** What the page sends: raw, checked and cut down here. */
export const SignupSourceInput = Type.Object(
  {
    /** Where the visitor came from: a URL, or host and path. */
    ref: Type.Optional(Type.String({ maxLength: 512 })),
    /** The page of our site the sign-up button was on. */
    page: Type.Optional(Type.String({ maxLength: 512 })),
    /** The link's utm_source. */
    utm: Type.Optional(Type.String({ maxLength: 128 })),
  },
  { additionalProperties: false },
);
export type SignupSourceInput = Static<typeof SignupSourceInput>;

export interface SignupSource {
  method: 'password' | 'github' | 'google';
  refHost?: string;
  refPath?: string;
  pageHost?: string;
  pagePath?: string;
  utmSource?: string;
}

const HOST = /^[a-z0-9.-]{1,253}$/;
const UTM = /^[A-Za-z0-9._-]{1,64}$/;

/** A URL's host and path: no query, no fragment, no credentials, no port. */
export function hostAndPath(raw: string | undefined): { host: string; path: string } | null {
  const v = raw?.trim();
  if (!v) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!HOST.test(host) || !host.includes('.')) return null;
  const path = url.pathname === '/' ? '' : url.pathname.slice(0, 120);
  return { host, path };
}

export function signupSource(
  method: SignupSource['method'],
  input?: SignupSourceInput | null,
): SignupSource {
  const out: SignupSource = { method };
  const ref = hostAndPath(input?.ref);
  if (ref) {
    out.refHost = ref.host;
    if (ref.path) out.refPath = ref.path;
  }
  const page = hostAndPath(input?.page);
  if (page) {
    out.pageHost = page.host;
    if (page.path) out.pagePath = page.path;
  }
  const utm = input?.utm?.trim();
  if (utm && UTM.test(utm)) out.utmSource = utm;
  return out;
}

const LIST = new URL('../../../assets/disposable-domains.txt', import.meta.url);
let flagged: Set<string> | null = null;

/** The maintained list (assets/disposable-domains.txt) plus the refusing list. */
export function flagDomains(refusing: Set<string>): Set<string> {
  if (!flagged) {
    flagged = new Set(refusing);
    try {
      for (const line of readFileSync(LIST, 'utf8').split('\n')) {
        const d = line.replace(/#.*/, '').trim().toLowerCase();
        if (d) flagged.add(d);
      }
    } catch {
      // Without the file only the refusing list flags; a flag is never worth a failed sign-up.
    }
  }
  return flagged;
}

/** True when the address's domain is on the maintained list or the refusing one. */
export function isFlaggedDisposable(refusing: Set<string>, email: string): boolean {
  return isDisposable(flagDomains(refusing), email);
}
