// SPDX-License-Identifier: AGPL-3.0-only

import type { Get } from './sources.js';

const MAX = 32 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** Reads the sources over HTTPS: three tries, no redirect to another scheme, nothing endless. */
export function httpGet(
  fetcher: typeof fetch = fetch,
  wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
): Get {
  return async (url) => {
    for (let n = 1; ; n++) {
      try {
        const res = await fetcher(url, {
          headers: { 'user-agent': 'watchlog-security-lists', accept: '*/*' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status === 404) return undefined;
        if (!res.ok) throw new Error(`${url} answered ${res.status}`);
        if (!res.url.startsWith('https://')) throw new Error(`${url} led to ${res.url}`);
        const body = await res.text();
        if (body.length > MAX) throw new Error(`${url} is too large`);
        return body;
      } catch (err) {
        if (n >= 3) throw err;
        await wait(n * 2_000);
      }
    }
  };
}
