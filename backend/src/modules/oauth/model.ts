// SPDX-License-Identifier: AGPL-3.0-only
// OAuth 2.1 for the MCP server (ADR-274): the constants, the addresses and the errors that
// the authorization server, the resource server (/mcp) and the consent page share.
//
// The issuer is the instance's public URL; the protected resource is <public URL>/mcp,
// exactly as users type it into Claude or ChatGPT. Tokens are opaque, stored as SHA-256:
//   wl_oat_  access token, 1 hour, only for /mcp (RFC 8707: bound to that resource);
//   wl_ort_  refresh token, only with offline_access, rotated on every use;
//   wl_oac_  authorization code, single use, 60 seconds;
//   wlc_     a registered client's ID (RFC 7591); wl_ocs_ its secret, when it asked for one.
import { createHash, timingSafeEqual } from 'node:crypto';

export const ACCESS_TOKEN_PREFIX = 'wl_oat_';
export const REFRESH_TOKEN_PREFIX = 'wl_ort_';
export const CODE_PREFIX = 'wl_oac_';
export const CLIENT_ID_PREFIX = 'wlc_';
export const CLIENT_SECRET_PREFIX = 'wl_ocs_';
/** A grant's display prefix in Settings, as a token's is "wl_pat_7Kq2". */
export const GRANT_PREFIX = 'wl_oag_';

const VALUE = /^[A-Za-z0-9_-]{43}$/;
export const isAccessToken = (v: string) =>
  v.startsWith(ACCESS_TOKEN_PREFIX) && VALUE.test(v.slice(ACCESS_TOKEN_PREFIX.length));
export const isRefreshToken = (v: string) =>
  v.startsWith(REFRESH_TOKEN_PREFIX) && VALUE.test(v.slice(REFRESH_TOKEN_PREFIX.length));
export const isCode = (v: string) =>
  v.startsWith(CODE_PREFIX) && VALUE.test(v.slice(CODE_PREFIX.length));

export const ACCESS_TOKEN_TTL_S = 3600;
/** A refresh token not used for this long ends the grant (each rotation starts it again). */
export const REFRESH_TOKEN_TTL_MS = 90 * 86_400_000;
export const CODE_TTL_MS = 60_000;
/** Active grants per user, across orgs; personal API tokens count apart (10). */
export const MAX_GRANTS_PER_USER = 20;
/** A registered client never used is deleted after this. */
export const UNUSED_CLIENT_KEPT_MS = 30 * 86_400_000;

/** What a grant may do: read, as a read API token (ADR-125). */
export const READ_SCOPE = 'read';
export const OFFLINE_SCOPE = 'offline_access';
export const SCOPES_SUPPORTED = [READ_SCOPE, OFFLINE_SCOPE] as const;

/** The backend's OAuth endpoints (the web image forwards them; /oauth/authorize is a page). */
export const OAUTH_PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  register: '/oauth/register',
  revoke: '/oauth/revoke',
  protectedResource: '/.well-known/oauth-protected-resource',
  authorizationServer: '/.well-known/oauth-authorization-server',
  appsChallenge: '/.well-known/openai-apps-challenge',
} as const;

export interface OAuthUrls {
  issuer: string;
  /** The MCP server as users type it: what tokens are bound to. */
  resource: string;
  resourceMetadata: string;
  authorize: string;
  token: string;
  register: string;
  revoke: string;
}

/** The addresses of one instance, from its public URL (no trailing slash). */
export function oauthUrls(base: string): OAuthUrls {
  const b = base.replace(/\/+$/, '');
  return {
    issuer: b,
    resource: `${b}/mcp`,
    resourceMetadata: `${b}${OAUTH_PATHS.protectedResource}`,
    authorize: `${b}${OAUTH_PATHS.authorize}`,
    token: `${b}${OAUTH_PATHS.token}`,
    register: `${b}${OAUTH_PATHS.register}`,
    revoke: `${b}${OAUTH_PATHS.revoke}`,
  };
}

/** Whether a `resource` parameter names this MCP server (a trailing slash is the same). */
export function isOwnResource(urls: OAuthUrls, resource: string): boolean {
  return resource === urls.resource || resource === `${urls.resource}/`;
}

/** The scope a request asks for: read, with offline_access when named; null when invalid. */
export function parseScope(raw: string | undefined): { offline: boolean } | null {
  if (raw === undefined || raw.trim() === '') return { offline: false };
  const parts = raw.trim().split(/\s+/);
  if (!parts.every((p) => (SCOPES_SUPPORTED as readonly string[]).includes(p))) return null;
  return { offline: parts.includes(OFFLINE_SCOPE) };
}

export const scopeString = (offline: boolean) =>
  offline ? `${READ_SCOPE} ${OFFLINE_SCOPE}` : READ_SCOPE;

/** The WWW-Authenticate challenge of a 401 from /mcp (RFC 9728 §5.1). */
export function mcpChallenge(urls: OAuthUrls, error?: 'invalid_token'): string {
  return [
    'Bearer realm="WatchLog"',
    ...(error ? [`error="${error}"`] : []),
    `resource_metadata="${urls.resourceMetadata}"`,
    `scope="${READ_SCOPE}"`,
  ].join(', ');
}

// ---------------------------------------------------------------- errors (RFC 6749 §5.2)

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'access_denied'
  | 'server_error'
  | 'temporarily_unavailable'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'unsupported_token_type';

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    readonly description: string,
    /** 400 by default; invalid_client is 401 (RFC 6749 §5.2). */
    readonly status = code === 'invalid_client' ? 401 : 400,
  ) {
    super(description);
    this.name = 'OAuthError';
  }

  body() {
    return { error: this.code, error_description: this.description };
  }
}

// ---------------------------------------------------------------- PKCE (RFC 7636, S256 only)

const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export const isCodeChallenge = (v: string) => CHALLENGE.test(v);

/** Whether a code_verifier matches the S256 code_challenge the authorization request sent. */
export function pkceMatches(challenge: string, verifier: string): boolean {
  if (!VERIFIER.test(verifier) || !CHALLENGE.test(challenge)) return false;
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return timingSafeEqual(Buffer.from(computed), Buffer.from(challenge));
}

// ---------------------------------------------------------------- redirect URIs

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes no app may receive a code on, whatever it registers. */
const FORBIDDEN_SCHEMES = new Set([
  'javascript:',
  'data:',
  'file:',
  'vbscript:',
  'blob:',
  'about:',
]);

/** http://localhost, http://127.0.0.1 or http://[::1], any port: an app on the user's machine. */
export function isLoopbackUri(u: URL): boolean {
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname);
}

/** A private-use scheme (RFC 8252 §7.1, e.g. cursor://…): an app on the user's machine. */
export function isAppScheme(u: URL): boolean {
  return u.protocol !== 'https:' && u.protocol !== 'http:';
}

/**
 * Why a redirect URI can't be registered, or null when it can: https anywhere, http only on
 * the loopback address (RFC 8252 §7.3), or an app's own scheme with a dot in it (§7.1).
 * Never a fragment, never credentials in the URL.
 */
export function redirectUriProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    return 'a redirect URI must be a string of at most 2,048 characters';
  }
  if (!URL.canParse(raw)) return 'a redirect URI must be an absolute URL';
  const u = new URL(raw);
  if (u.hash || raw.includes('#')) return 'a redirect URI must not have a fragment';
  if (u.username || u.password) return 'a redirect URI must not carry credentials';
  if (FORBIDDEN_SCHEMES.has(u.protocol)) return `${u.protocol} redirect URIs are not allowed`;
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:') {
    return isLoopbackUri(u)
      ? null
      : 'http redirect URIs are allowed only on localhost, 127.0.0.1 or [::1]';
  }
  // A private-use scheme: reverse domain name notation (RFC 8252 §7.1).
  return u.protocol.includes('.') || /^[a-z][a-z0-9+-]{2,}:$/.test(u.protocol)
    ? null
    : 'a redirect URI must use https, a loopback address or an app scheme';
}

/** A loopback URI without its port, to compare two of them (RFC 8252 §7.3). */
function withoutPort(u: URL): string {
  return `${u.protocol}//${u.hostname}${u.pathname}${u.search}`;
}

/**
 * Whether a requested redirect URI is one of the client's: the same string, or a loopback
 * URI that differs only in its port (Claude Code listens on any free port).
 */
export function redirectMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  if (!URL.canParse(requested)) return false;
  const want = new URL(requested);
  if (!isLoopbackUri(want) || want.hash) return false;
  return registered.some((r) => {
    if (!URL.canParse(r)) return false;
    const u = new URL(r);
    return isLoopbackUri(u) && withoutPort(u) === withoutPort(want);
  });
}

/** What the consent page names: the host an https redirect goes to, or the local app. */
export function redirectTarget(uri: string): { host: string; local: boolean } {
  const u = new URL(uri);
  if (isLoopbackUri(u)) return { host: u.host, local: true };
  if (isAppScheme(u)) return { host: u.protocol.slice(0, -1), local: true };
  return { host: u.host, local: false };
}

/** The redirect back to the app, with `iss` on every one of them (RFC 9207). */
export function redirectWith(
  uri: string,
  params: Record<string, string | undefined>,
  issuer: string,
): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  u.searchParams.set('iss', issuer);
  return u.toString();
}
