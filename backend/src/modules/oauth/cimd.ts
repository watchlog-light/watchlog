// SPDX-License-Identifier: AGPL-3.0-only
// Client ID metadata documents (ADR-274; draft-ietf-oauth-client-id-metadata-document): an
// app's client_id is an https URL whose JSON describes it. ChatGPT uses
// https://chatgpt.com/oauth/client.json, Claude Code https://claude.ai/oauth/claude-code-client-metadata.
//
// The fetch is a server-side request to an address someone else chose, so it goes through
// the egress policy (ADR-181) in every edition: public addresses only, checked again at
// connect time, no redirects, no outbound proxy; 5 seconds, 64 KB. The document is cached
// as its Cache-Control says (at most a day; an hour without one).
import { fetch as undiciFetch } from 'undici';
import { EgressPolicy, EgressRefused } from '../../lib/egress.js';
import { text } from '../mcp/output.js';
import { redirectUriProblem } from './model.js';

export const CIMD_TIMEOUT_MS = 5_000;
export const CIMD_MAX_BYTES = 64 * 1024;
export const CIMD_DEFAULT_TTL_MS = 3_600_000;
export const CIMD_MAX_TTL_MS = 86_400_000;
export const MAX_REDIRECT_URIS = 10;

export class CimdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CimdError';
  }
}

/** What WatchLog keeps of a client's document. */
export interface ClientDocument {
  name: string | null;
  clientUri: string | null;
  redirectUris: string[];
}

/** Whether a client_id is a metadata document's URL (else a registered client's ID). */
export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith('https://');
}

/**
 * Why a URL can't be a client_id, or null: https, a path, no fragment, no credentials, no
 * dot segments (the draft's §3).
 */
export function cimdUrlProblem(clientId: string): string | null {
  if (clientId.length > 2048 || !URL.canParse(clientId)) return 'not a valid URL';
  const u = new URL(clientId);
  if (u.protocol !== 'https:') return 'a client ID URL must use https';
  if (u.hash || clientId.includes('#')) return 'a client ID URL must not have a fragment';
  if (u.username || u.password) return 'a client ID URL must not carry credentials';
  if (u.pathname === '/' || u.pathname === '') return 'a client ID URL must have a path';
  if (/(^|\/)\.\.?(\/|$)/.test(clientId.slice(u.origin.length).split('?')[0]!)) {
    return 'a client ID URL must not have dot segments';
  }
  return null;
}

/** The Cache-Control lifetime, clamped to a day; no-store and no-cache mean refetch each time. */
export function cacheLifetimeMs(header: string | null): number {
  if (!header) return CIMD_DEFAULT_TTL_MS;
  const h = header.toLowerCase();
  if (/(^|,)\s*(no-store|no-cache)\s*(,|$)/.test(h)) return 0;
  const m = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/.exec(h);
  if (!m) return CIMD_DEFAULT_TTL_MS;
  return Math.min(Number(m[1]) * 1000, CIMD_MAX_TTL_MS);
}

const methodsOf = (doc: Record<string, unknown>): string[] => {
  const out: string[] = [];
  if (typeof doc.token_endpoint_auth_method === 'string') out.push(doc.token_endpoint_auth_method);
  if (Array.isArray(doc.token_endpoint_auth_methods_supported)) {
    for (const m of doc.token_endpoint_auth_methods_supported)
      if (typeof m === 'string') out.push(m);
  }
  return out;
};

/** Checks a fetched document against the URL it came from; what WatchLog keeps of it. */
export function validateDocument(clientId: string, body: unknown): ClientDocument {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new CimdError('the client metadata document is not a JSON object');
  }
  const doc = body as Record<string, unknown>;
  if (doc.client_id !== clientId) {
    throw new CimdError("the document's client_id is not the URL it was fetched from");
  }
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    throw new CimdError(`the document must list 1 to ${MAX_REDIRECT_URIS} redirect_uris`);
  }
  for (const u of uris) {
    const problem = redirectUriProblem(u);
    if (problem) throw new CimdError(`the document's redirect_uris: ${problem}`);
  }
  // A document describes a public client: never a shared secret (the draft's §4). An app
  // that also offers private_key_jwt (ChatGPT) signs in as a public client here, with PKCE.
  const methods = methodsOf(doc);
  if (methods.some((m) => m.startsWith('client_secret'))) {
    throw new CimdError('a client metadata document cannot use a client secret');
  }
  if (methods.length > 0 && !methods.includes('none')) {
    throw new CimdError(
      'WatchLog signs in apps described by a metadata document as public clients (token_endpoint_auth_method "none")',
    );
  }
  const grants = doc.grant_types;
  if (Array.isArray(grants) && !grants.includes('authorization_code')) {
    throw new CimdError('the document does not allow the authorization_code grant');
  }
  const clientUri =
    typeof doc.client_uri === 'string' &&
    doc.client_uri.length <= 2048 &&
    URL.canParse(doc.client_uri) &&
    new URL(doc.client_uri).protocol === 'https:'
      ? doc.client_uri
      : null;
  return {
    name: clientName(doc.client_name),
    clientUri,
    redirectUris: [...new Set(uris as string[])],
  };
}

/** An app's name as data (ADR-129): cleaned, at most 100 characters; null when empty. */
export function clientName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = text(raw, 100);
  return v ? v : null;
}

export interface CimdFetchResult {
  document: ClientDocument;
  ttlMs: number;
}

/** The HTTP client: undici's fetch, so the egress policy's dispatcher applies; tests swap it. */
export type CimdHttp = (url: string, init: Record<string, unknown>) => Promise<Response>;

export class CimdFetcher {
  constructor(
    private readonly egress: EgressPolicy,
    private readonly fetchImpl: CimdHttp = undiciFetch as unknown as CimdHttp,
    private readonly limits = { timeoutMs: CIMD_TIMEOUT_MS, maxBytes: CIMD_MAX_BYTES },
  ) {}

  async close(): Promise<void> {
    await this.egress.close();
  }

  async fetch(clientId: string): Promise<CimdFetchResult> {
    const problem = cimdUrlProblem(clientId);
    if (problem) throw new CimdError(problem);
    try {
      await this.egress.assertUrl(clientId);
    } catch (err) {
      if (err instanceof EgressRefused) {
        throw new CimdError(`WatchLog doesn't fetch from internal addresses: ${err.message}`);
      }
      throw err;
    }
    let res: Response;
    try {
      res = await this.fetchImpl(clientId, {
        redirect: 'error',
        signal: AbortSignal.timeout(this.limits.timeoutMs),
        headers: { accept: 'application/json' },
        // The egress policy's agent: every connection resolves through its checked lookup.
        dispatcher: this.egress.dispatcher,
      });
    } catch (err) {
      const e = err as Error;
      const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
      throw new CimdError(
        timedOut
          ? `the client metadata document did not answer within ${this.limits.timeoutMs / 1000} s`
          : 'the client metadata document could not be fetched',
      );
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw new CimdError(`the client metadata document answered ${res.status}`);
    }
    const type = res.headers.get('content-type') ?? '';
    if (!/^application\/([a-z0-9.+-]+\+)?json\b/i.test(type)) {
      await res.body?.cancel().catch(() => {});
      throw new CimdError('the client metadata document is not JSON');
    }
    const raw = await readCapped(res, this.limits.maxBytes);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new CimdError('the client metadata document is not valid JSON');
    }
    return {
      document: validateDocument(clientId, body),
      ttlMs: cacheLifetimeMs(res.headers.get('cache-control')),
    };
  }
}

/** The body as text, refused past `max` bytes without reading the rest. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new CimdError(`the client metadata document is larger than ${max / 1024} KB`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new CimdError(`the client metadata document is larger than ${max / 1024} KB`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
