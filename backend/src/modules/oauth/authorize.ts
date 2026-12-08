// SPDX-License-Identifier: AGPL-3.0-only
// The authorization request (ADR-274), checked the same way when the consent page opens and
// when the user answers. RFC 6749 §4.1.2.1: until the client and its redirect URI are known
// to be right, nothing is sent back to it (the page shows the problem); after that, errors go
// back to the app, with `state` and `iss` (RFC 9207) like every answer.
import type { Database } from '../../db/index.js';
import type { CimdFetcher } from './cimd.js';
import { resolveClient, type OAuthClient } from './clients.js';
import {
  isCodeChallenge,
  isOwnResource,
  OAuthError,
  parseScope,
  redirectMatches,
  redirectWith,
  type OAuthUrls,
} from './model.js';

export const AUTHORIZE_PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'scope',
  'state',
  'code_challenge',
  'code_challenge_method',
  'resource',
] as const;
export type AuthorizeParams = Partial<Record<(typeof AUTHORIZE_PARAMS)[number], string>>;

export type AuthorizeCheck =
  /** Shown on the page; the app is not told (its identity or address can't be trusted). */
  | { kind: 'fatal'; message: string }
  /** An error the app is told about, at its own redirect URI. */
  | { kind: 'redirect'; to: string }
  | {
      kind: 'ok';
      client: OAuthClient;
      redirectUri: string;
      redirectGiven: boolean;
      offline: boolean;
      resource: string;
      state: string | undefined;
      codeChallenge: string;
    };

/** The request's parameters, each once and a string; null when one is repeated. */
export function authorizeParams(query: Record<string, unknown>): AuthorizeParams | null {
  const out: AuthorizeParams = {};
  for (const k of AUTHORIZE_PARAMS) {
    const v = query[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') return null;
    out[k] = v;
  }
  return out;
}

export async function checkAuthorize(
  db: Database,
  cimd: CimdFetcher,
  urls: OAuthUrls,
  p: AuthorizeParams,
  now: Date,
): Promise<AuthorizeCheck> {
  if (!p.client_id) return { kind: 'fatal', message: 'The request names no app (client_id).' };
  let client: OAuthClient;
  try {
    client = await resolveClient(db, cimd, p.client_id, now);
  } catch (err) {
    if (err instanceof OAuthError) return { kind: 'fatal', message: `${err.description}.` };
    throw err;
  }
  let redirectUri: string;
  if (p.redirect_uri !== undefined) {
    if (!redirectMatches(client.redirectUris, p.redirect_uri)) {
      return {
        kind: 'fatal',
        message: "The address this request returns to isn't one the app registered.",
      };
    }
    redirectUri = p.redirect_uri;
  } else if (client.redirectUris.length === 1) {
    redirectUri = client.redirectUris[0]!;
  } else {
    return { kind: 'fatal', message: 'The request names no redirect_uri.' };
  }
  const fail = (error: string, description: string): AuthorizeCheck => ({
    kind: 'redirect',
    to: redirectWith(
      redirectUri,
      { error, error_description: description, state: p.state },
      urls.issuer,
    ),
  });
  if (p.response_type !== 'code') {
    return fail('unsupported_response_type', 'WatchLog supports response_type=code only');
  }
  if (!p.code_challenge) {
    return fail('invalid_request', 'PKCE is required: send code_challenge with S256');
  }
  if (p.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'PKCE needs code_challenge_method=S256 (plain is refused)');
  }
  if (!isCodeChallenge(p.code_challenge)) {
    return fail('invalid_request', 'code_challenge is not a S256 challenge');
  }
  const scope = parseScope(p.scope);
  if (!scope) return fail('invalid_scope', 'WatchLog grants read and offline_access only');
  if (p.resource !== undefined && !isOwnResource(urls, p.resource)) {
    return fail('invalid_target', `This WatchLog issues tokens for ${urls.resource} only`);
  }
  return {
    kind: 'ok',
    client,
    redirectUri,
    redirectGiven: p.redirect_uri !== undefined,
    offline: scope.offline,
    // Tokens are bound to the MCP server however the app spelled it.
    resource: urls.resource,
    state: p.state,
    codeChallenge: p.code_challenge,
  };
}
