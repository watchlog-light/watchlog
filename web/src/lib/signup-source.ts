// SPDX-License-Identifier: AGPL-3.0-only
// Where a sign-up came from (ADR-311), read once from the sign-up page's own address and
// document.referrer: `?ref=` (the page that sent the visitor to the site, added to the site's
// sign-up links by its script), `?page=` (the site page the button was on) and utm_source.
// Nothing is stored in the browser; the server keeps hosts and paths only, never a query string.
export interface SignupSource {
  ref?: string;
  page?: string;
  utm?: string;
}

const MAX = 512;

export function signupSourceOf(href: string, referrer: string): SignupSource | undefined {
  if (!URL.canParse(href)) return undefined;
  const here = new URL(href);
  const q = here.searchParams;
  const cut = (v: string | null | undefined) => (v ? v.slice(0, MAX) : undefined);
  // A referrer from this app itself (sign-in, then "Create an account") says nothing.
  const outside =
    referrer && URL.canParse(referrer) && new URL(referrer).origin !== here.origin
      ? referrer
      : undefined;
  const ref = cut(q.get('ref')) ?? cut(outside);
  const page = cut(q.get('page'));
  const utm = cut(q.get('utm_source'));
  const out: SignupSource = {
    ...(ref ? { ref } : {}),
    ...(page ? { page } : {}),
    ...(utm ? { utm } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}
