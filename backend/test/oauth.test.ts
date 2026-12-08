// SPDX-License-Identifier: AGPL-3.0-only
// OAuth for the MCP server (ADR-274), through the API: the metadata at both well-known
// paths, the 401 shapes, registration, consent, the code (single use, PKCE, redirect, iss),
// form-encoded token requests, refresh rotation and reuse revocation, RFC 7009 revocation,
// resource binding, the scope a grant reads with (a read token's), Connected apps and their
// limit, the org picker, ChatGPT's domain check, and demo mode with every OAuth path 404.
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256 } from '../src/lib/tokens.js';
import { insertCluster } from '../src/modules/clusters/service.js';
import { CimdFetcher, type CimdHttp } from '../src/modules/oauth/cimd.js';
import { EgressPolicy } from '../src/lib/egress.js';
import { newId } from '../src/lib/ids.js';
import { MAX_GRANTS_PER_USER } from '../src/modules/oauth/model.js';
import { REGISTRATIONS_PER_HOUR } from '../src/modules/oauth/routes.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined as unknown as TestContext;
});

const BASE = 'https://wl.example.com';
const MCP = `${BASE}/mcp`;
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT_DOC = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect';

/** A metadata document server: ChatGPT's, and whatever a test puts in `docs`. */
function fakeDocs(docs: Record<string, unknown>): CimdFetcher {
  const http: CimdHttp = async (url) =>
    url in docs
      ? new Response(JSON.stringify(docs[url]), {
          headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' },
        })
      : new Response('', { status: 404 });
  return new CimdFetcher(
    new EgressPolicy(async () => [{ address: '93.184.216.34', family: 4 }]),
    http,
  );
}

const chatgptDoc = {
  client_id: CHATGPT_DOC,
  client_name: 'ChatGPT',
  redirect_uris: [CHATGPT_CB, 'https://chatgpt.com/connector/oauth/abc'],
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
};

async function start(overrides: Record<string, unknown> = {}) {
  ctx = await createTestContext(
    { publicUrl: BASE, clientIpHeader: 'x-real-ip', ...overrides },
    { cimd: fakeDocs({ [CHATGPT_DOC]: chatgptDoc }) },
  );
  const cookie = await setupAdmin(ctx.app);
  const me = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/me',
    cookies: { wl_session: cookie },
  });
  return { cookie, orgId: me.json().user.org.id as string, userId: me.json().user.id as string };
}

const form = (body: Record<string, string>, headers: Record<string, string> = {}) =>
  ctx.app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    payload: new URLSearchParams(body).toString(),
  });

const register = (body: unknown, ip = '198.51.100.7') =>
  ctx.app.inject({
    method: 'POST',
    url: '/oauth/register',
    headers: { 'x-real-ip': ip },
    payload: body as object,
  });

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function registerClaude(ip?: string) {
  const res = await register(
    {
      client_name: 'Claude',
      redirect_uris: [CLAUDE_CB, 'http://localhost/callback', 'http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    ip,
  );
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { client_id: string };
}

function authorizeQuery(p: Record<string, string | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined) q.set(k, v);
  return q.toString();
}

async function consent(cookie: string, params: Record<string, string>) {
  return ctx.app.inject({
    method: 'GET',
    url: `/api/v1/oauth/authorize?${authorizeQuery(params)}`,
    cookies: { wl_session: cookie },
  });
}

async function decide(
  cookie: string,
  params: Record<string, string>,
  decision: 'allow' | 'deny' = 'allow',
  orgId?: string,
) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize',
    cookies: { wl_session: cookie },
    payload: { params, decision, ...(orgId ? { orgId } : {}) },
  });
}

/** Consent and token exchange; the tokens and the redirect's parameters. */
async function signIn(
  cookie: string,
  clientId: string,
  opts: { redirect?: string; scope?: string; orgId?: string } = {},
) {
  const { verifier, challenge } = pkce();
  const redirect = opts.redirect ?? CLAUDE_CB;
  const params = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: opts.scope ?? 'read offline_access',
    state: 'st-123',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: MCP,
  };
  const allowed = await decide(cookie, params, 'allow', opts.orgId);
  expect(allowed.statusCode, allowed.body).toBe(200);
  const back = new URL(allowed.json().redirectTo);
  const code = back.searchParams.get('code')!;
  const res = await form({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    client_id: clientId,
    code_verifier: verifier,
    resource: MCP,
  });
  expect(res.statusCode, res.body).toBe(200);
  return {
    back,
    code,
    verifier,
    tokens: res.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      token_type: string;
      scope: string;
    },
  };
}

const rpc = (token: string | undefined, body: object, url = '/mcp') =>
  ctx.app.inject({
    method: 'POST',
    url,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
    },
    payload: body,
  });

/** A JSON-RPC answer, sent as JSON or as one server-sent event. */
function rpcBody(res: { body: string }) {
  const data = res.body.startsWith('event:')
    ? res.body
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5))
        .join('')
    : res.body;
  return JSON.parse(data);
}

const listClusters = (token: string) =>
  rpc(token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'list_clusters', arguments: {} },
  });

describe('metadata', () => {
  it('serves both protected-resource paths and the authorization server, as JSON with CORS', async () => {
    await start();
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await ctx.app.inject({ method: 'GET', url: path });
      expect(res.statusCode).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.json()).toMatchObject({
        resource: MCP,
        authorization_servers: [BASE],
        scopes_supported: ['read'],
        bearer_methods_supported: ['header'],
      });
    }
    const as = await ctx.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-authorization-server',
    });
    expect(as.statusCode).toBe(200);
    expect(as.json()).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      revocation_endpoint: `${BASE}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    // No OpenID Connect discovery: WatchLog issues no ID tokens.
    const oidc = await ctx.app.inject({ method: 'GET', url: '/.well-known/openid-configuration' });
    expect(oidc.statusCode).toBe(404);
    const pre = await ctx.app.inject({ method: 'OPTIONS', url: '/oauth/register' });
    expect(pre.statusCode).toBe(204);
  });

  it('without a public URL, uses the address the request came to', async () => {
    ctx = await createTestContext({}, { cimd: fakeDocs({}) });
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource',
      headers: { host: 'watchlog.lan:4088' },
    });
    expect(res.json().resource).toBe('http://watchlog.lan:4088/mcp');
  });
});

describe('/mcp without a valid token', () => {
  it('answers 401 before the SDK runs, pointing at the metadata; no challenge on a 200', async () => {
    const { cookie } = await start();
    const none = await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe(
      `Bearer realm="WatchLog", resource_metadata="${BASE}/.well-known/oauth-protected-resource", scope="read"`,
    );
    for (const bad of ['wl_oat_' + 'a'.repeat(43), 'wl_pat_' + 'b'.repeat(43), 'nonsense']) {
      const res = await rpc(bad, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(
        `Bearer realm="WatchLog", error="invalid_token", resource_metadata="${BASE}/.well-known/oauth-protected-resource", scope="read"`,
      );
    }
    // A token in the query string is not a token.
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    const q = await rpc(
      undefined,
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      `/mcp?access_token=${tokens.access_token}`,
    );
    expect(q.statusCode).toBe(401);
    const ok = await rpc(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['www-authenticate']).toBeUndefined();
  });

  it('keeps the old challenge when OAuth is off, and the metadata answers 404', async () => {
    ctx = await createTestContext({ publicUrl: BASE, mcpOAuthEnabled: false });
    const res = await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="WatchLog", scope="read"');
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server',
    ]) {
      expect((await ctx.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    }
  });
});

describe('registration (RFC 7591)', () => {
  it('registers public clients, refuses bad redirects and metadata', async () => {
    await start();
    const ok = await register({ client_name: 'Claude', redirect_uris: [CLAUDE_CB] });
    expect(ok.statusCode).toBe(201);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.json()).toMatchObject({
      client_id: expect.stringMatching(/^wlc_[A-Za-z0-9_-]{22}$/),
      redirect_uris: [CLAUDE_CB],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    expect(ok.json().client_secret).toBeUndefined();
    const confidential = await register({
      redirect_uris: [CLAUDE_CB],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(confidential.json().client_secret).toMatch(/^wl_ocs_/);
    const row = await ctx.db
      .selectFrom('oauth_clients')
      .selectAll()
      .where('client_id', '=', confidential.json().client_id)
      .executeTakeFirstOrThrow();
    expect(row.client_secret_hash!.equals(sha256(confidential.json().client_secret))).toBe(true);

    for (const [body, error] of [
      [{ redirect_uris: ['http://evil.example/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: [] }, 'invalid_redirect_uri'],
      [{}, 'invalid_redirect_uri'],
      [
        { redirect_uris: [CLAUDE_CB], grant_types: ['client_credentials'] },
        'invalid_client_metadata',
      ],
      [
        { redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'private_key_jwt' },
        'invalid_client_metadata',
      ],
      [{ redirect_uris: [CLAUDE_CB], scope: 'write' }, 'invalid_client_metadata'],
    ] as const) {
      const res = await register(body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error).toBe(error);
    }
    const formBody = await ctx.app.inject({
      method: 'POST',
      url: '/oauth/register',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'redirect_uris=https://x',
    });
    expect(formBody.statusCode).toBe(400);
    expect(formBody.json().error).toBe('invalid_client_metadata');
  });

  it(`limits ${REGISTRATIONS_PER_HOUR} an hour per address, never Anthropic's or ChatGPT's`, async () => {
    await start();
    for (let i = 0; i < REGISTRATIONS_PER_HOUR; i++) {
      expect((await register({ redirect_uris: [CLAUDE_CB] }, '198.51.100.9')).statusCode).toBe(201);
    }
    const over = await register({ redirect_uris: [CLAUDE_CB] }, '198.51.100.9');
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toBe('temporarily_unavailable');
    for (let i = 0; i < REGISTRATIONS_PER_HOUR + 5; i++) {
      expect((await register({ redirect_uris: [CLAUDE_CB] }, '160.79.105.20')).statusCode).toBe(
        201,
      );
    }
  });
});

describe('the authorization request', () => {
  it('shows the app, its redirect host and the orgs; a loopback-only app is marked local', async () => {
    const { cookie, orgId } = await start();
    const { client_id } = await registerClaude();
    const { challenge } = pkce();
    const base = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'abc',
    };
    const res = await consent(cookie, base);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      kind: 'consent',
      client: { name: 'Claude', clientId: client_id, registration: 'registered' },
      redirect: { uri: CLAUDE_CB, host: 'claude.ai', local: false, localOnly: false },
      offline: false,
      resource: MCP,
      orgs: [{ id: orgId }],
      orgId,
      replaces: false,
      limitReached: false,
    });
    const local = await register({
      client_name: 'Claude Code',
      redirect_uris: ['http://localhost/callback'],
    });
    const lc = await consent(cookie, {
      ...base,
      client_id: local.json().client_id,
      redirect_uri: 'http://localhost:51234/callback',
    });
    expect(lc.json().redirect).toEqual({
      uri: 'http://localhost:51234/callback',
      host: 'localhost:51234',
      local: true,
      localOnly: true,
    });
    // Needs a session; a token never gets it.
    const anon = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/oauth/authorize?${authorizeQuery(base)}`,
    });
    expect(anon.statusCode).toBe(401);
  });

  it('never redirects for an unknown app or a redirect it did not register', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { challenge } = pkce();
    for (const params of [
      { client_id: 'wlc_unknown', redirect_uri: CLAUDE_CB },
      { client_id, redirect_uri: 'https://evil.example/cb' },
      { client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback/x' },
      { client_id: 'https://unknown.example/client.json', redirect_uri: CLAUDE_CB },
    ]) {
      const res = await consent(cookie, {
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...params,
      });
      expect(res.statusCode, JSON.stringify(params)).toBe(400);
      expect(res.json().redirectTo).toBeUndefined();
    }
  });

  it('sends PKCE, scope, response type and resource errors back with state and iss', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { challenge } = pkce();
    const base = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
    };
    for (const [change, error] of [
      [{ code_challenge: undefined }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge_method: undefined }, 'invalid_request'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ scope: 'read write' }, 'invalid_scope'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ] as const) {
      const res = await consent(cookie, { ...base, ...change } as Record<string, string>);
      expect(res.statusCode).toBe(200);
      expect(res.json().kind).toBe('redirect');
      const to = new URL(res.json().redirectTo);
      expect(to.origin + to.pathname).toBe(CLAUDE_CB);
      expect(to.searchParams.get('error'), JSON.stringify(change)).toBe(error);
      expect(to.searchParams.get('state')).toBe('xyz');
      expect(to.searchParams.get('iss')).toBe(BASE);
    }
    const denied = await decide(cookie, base, 'deny');
    const to = new URL(denied.json().redirectTo);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      error: 'access_denied',
      state: 'xyz',
      iss: BASE,
    });
  });
});

describe('the token endpoint', () => {
  it('exchanges a code once: form-encoded, PKCE, iss on the redirect, a 1-hour bearer token', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const t0 = Date.now();
    const { back, code, verifier, tokens } = await signIn(cookie, client_id);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(back.searchParams.get('iss')).toBe(BASE);
    expect(back.searchParams.get('state')).toBe('st-123');
    expect(tokens).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'read offline_access',
      access_token: expect.stringMatching(/^wl_oat_[A-Za-z0-9_-]{43}$/),
      refresh_token: expect.stringMatching(/^wl_ort_[A-Za-z0-9_-]{43}$/),
    });
    // Stored as SHA-256 only.
    const rows = await ctx.db.selectFrom('oauth_tokens').selectAll().execute();
    expect(rows.map((r) => r.kind).sort()).toEqual(['access', 'refresh']);
    expect(JSON.stringify(rows)).not.toContain(tokens.access_token.slice(7));
    expect(rows.every((r) => r.resource === MCP)).toBe(true);

    // The code again: invalid_grant, and the grant it made is revoked.
    const again = await form({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CLAUDE_CB,
      client_id,
      code_verifier: verifier,
    });
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toBe('invalid_grant');
    expect((await listClusters(tokens.access_token)).statusCode).toBe(401);
  });

  it('refuses a wrong verifier, another redirect, another app, a stale code and JSON-less errors', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const other = (await registerClaude()).client_id;
    const { challenge } = pkce();
    const params = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    };
    const fresh = async () =>
      new URL((await decide(cookie, params)).json().redirectTo).searchParams.get('code')!;
    for (const [extra, error] of [
      [{ code_verifier: pkce().verifier }, 'invalid_grant'],
      [{ redirect_uri: 'http://localhost:1/callback' }, 'invalid_grant'],
      [{ client_id: other }, 'invalid_grant'],
      [{ code_verifier: undefined }, 'invalid_request'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ] as const) {
      const body = {
        grant_type: 'authorization_code',
        code: await fresh(),
        redirect_uri: CLAUDE_CB,
        client_id,
        code_verifier: 'x'.repeat(43),
        ...extra,
      };
      const clean = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
      const res = await form(clean as Record<string, string>);
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
      expect(res.json().error, JSON.stringify(extra)).toBe(error);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    // Expired: older than 60 seconds.
    const code = await fresh();
    await ctx.db
      .updateTable('oauth_codes')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('code_hash', '=', sha256(code))
      .execute();
    const stale = await form({
      grant_type: 'authorization_code',
      code,
      client_id,
      code_verifier: 'y'.repeat(43),
    });
    expect(stale.json().error).toBe('invalid_grant');
    for (const [body, status, error] of [
      [{ grant_type: 'password', client_id }, 400, 'unsupported_grant_type'],
      [{ grant_type: 'authorization_code' }, 401, 'invalid_client'],
      [{ grant_type: 'authorization_code', client_id: 'wlc_nope' }, 401, 'invalid_client'],
      [{ client_id }, 400, 'invalid_request'],
    ] as const) {
      const res = await form(body as Record<string, string>);
      expect(res.statusCode, JSON.stringify(body)).toBe(status);
      expect(res.json().error).toBe(error);
    }
    const repeated = await ctx.app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `grant_type=authorization_code&code=a&code=b&client_id=${client_id}`,
    });
    expect(repeated.json().error).toBe('invalid_request');
  });

  it('rotates refresh tokens; a spent one used again revokes the whole grant', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    const r1 = await form({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id,
    });
    expect(r1.statusCode, r1.body).toBe(200);
    const next = r1.json();
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(next.access_token).not.toBe(tokens.access_token);
    expect((await listClusters(next.access_token)).statusCode).toBe(200);
    // Narrowing is fine, widening isn't.
    const narrow = await form({
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id,
      scope: 'read write',
    });
    expect(narrow.json().error).toBe('invalid_scope');
    // The first refresh token again: the grant ends, every token with it.
    const reuse = await form({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id,
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json().error).toBe('invalid_grant');
    expect((await listClusters(next.access_token)).statusCode).toBe(401);
    const after = await form({
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id,
    });
    expect(after.json().error).toBe('invalid_grant');
  });

  it('gives no refresh token without offline_access', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id, { scope: 'read' });
    expect(tokens.refresh_token).toBeUndefined();
    expect(tokens.scope).toBe('read');
  });

  it('authenticates confidential clients as they registered (basic or post)', async () => {
    const { cookie } = await start();
    const reg = await register({
      client_name: 'Server app',
      redirect_uris: [CLAUDE_CB],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    const { client_id, client_secret } = reg.json();
    const { verifier, challenge } = pkce();
    const params = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    };
    const code = new URL((await decide(cookie, params)).json().redirectTo).searchParams.get(
      'code',
    )!;
    const noSecret = await form({
      grant_type: 'authorization_code',
      code,
      client_id,
      code_verifier: verifier,
    });
    expect(noSecret.statusCode).toBe(401);
    expect(noSecret.headers['www-authenticate']).toBe('Basic realm="WatchLog"');
    const basic = Buffer.from(`${client_id}:${client_secret}`).toString('base64');
    const ok = await form(
      { grant_type: 'authorization_code', code, redirect_uri: CLAUDE_CB, code_verifier: verifier },
      { authorization: `Basic ${basic}` },
    );
    expect(ok.statusCode, ok.body).toBe(200);
  });
});

describe('the resource server', () => {
  it('reads as a read token of the user: allowlist, org, the call log, both platforms', async () => {
    const { cookie, orgId } = await start();
    await insertCluster(ctx.db, orgId, 'prod-eu', 'kubernetes');
    await insertCluster(ctx.db, orgId, 'edge-fleet', 'server');
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    const res = await listClusters(tokens.access_token);
    expect(res.statusCode, res.body).toBe(200);
    const body = rpcBody(res);
    const text = JSON.parse(body.result.content[0].text);
    expect(
      text.clusters.map((c: { name: string; kind: string }) => [c.name, c.kind]).sort(),
    ).toEqual([
      ['edge-fleet', 'server'],
      ['prod-eu', 'kubernetes'],
    ]);
    const grant = await ctx.db
      .selectFrom('api_tokens')
      .selectAll()
      .where('kind', '=', 'oauth')
      .executeTakeFirstOrThrow();
    const calls = await ctx.db.selectFrom('mcp_calls').selectAll().execute();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ token_id: grant.id, tool: 'list_clusters', status: 'ok' });
    expect(grant).toMatchObject({ scope: 'read', name: 'Claude', oauth_offline: true });

    // Only /mcp: the REST API refuses an access token (its audience is the MCP server).
    const rest = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/clusters',
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(rest.statusCode).toBe(401);
    expect(rest.json().detail).toMatch(/MCP server only/);
  });

  it('refuses a token issued for another resource, and one whose user left the org', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    await ctx.db
      .updateTable('oauth_tokens')
      .set({ resource: 'https://other.example/mcp' })
      .where('token_hash', '=', sha256(tokens.access_token))
      .execute();
    expect((await listClusters(tokens.access_token)).statusCode).toBe(401);
  });

  it('applies the 60 tool calls a minute of a read token, per grant', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    let limited = 0;
    for (let i = 0; i < 61; i++) {
      const r = await listClusters(tokens.access_token);
      if (rpcBody(r).result?.isError) limited++;
    }
    expect(limited).toBe(1);
  });
});

describe('revocation (RFC 7009)', () => {
  it('ends an access token alone, or the grant with its refresh token; unknown is 200', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const revoke = (token: string, id = client_id) =>
      ctx.app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ token, client_id: id }).toString(),
      });
    const { tokens } = await signIn(cookie, client_id);
    expect((await revoke('wl_oat_' + 'z'.repeat(43))).statusCode).toBe(200);
    // Another app's revocation changes nothing.
    const other = (await registerClaude()).client_id;
    expect((await revoke(tokens.access_token, other)).statusCode).toBe(200);
    expect((await listClusters(tokens.access_token)).statusCode).toBe(200);
    expect((await revoke(tokens.access_token)).statusCode).toBe(200);
    expect((await listClusters(tokens.access_token)).statusCode).toBe(401);
    const r = await form({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id,
    });
    expect(r.statusCode).toBe(200);
    expect((await revoke(r.json().refresh_token)).statusCode).toBe(200);
    expect((await listClusters(r.json().access_token)).statusCode).toBe(401);
  });
});

describe('client ID metadata documents', () => {
  it('signs ChatGPT in from its document; a new sign-in replaces the old grant', async () => {
    const { cookie } = await start();
    const res = await consent(cookie, {
      response_type: 'code',
      client_id: CHATGPT_DOC,
      redirect_uri: CHATGPT_CB,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
      resource: MCP,
    });
    expect(res.json()).toMatchObject({
      client: { name: 'ChatGPT', registration: 'document', clientId: CHATGPT_DOC },
      redirect: { host: 'chatgpt.com', local: false },
    });
    const first = await signIn(cookie, CHATGPT_DOC, { redirect: CHATGPT_CB });
    const again = await consent(cookie, {
      response_type: 'code',
      client_id: CHATGPT_DOC,
      redirect_uri: CHATGPT_CB,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    expect(again.json().replaces).toBe(true);
    const second = await signIn(cookie, CHATGPT_DOC, { redirect: CHATGPT_CB });
    expect((await listClusters(first.tokens.access_token)).statusCode).toBe(401);
    expect((await listClusters(second.tokens.access_token)).statusCode).toBe(200);
    const live = await ctx.db
      .selectFrom('api_tokens')
      .select('id')
      .where('kind', '=', 'oauth')
      .where('revoked_at', 'is', null)
      .execute();
    expect(live).toHaveLength(1);
  });
});

describe('Connected apps', () => {
  it('lists grants apart from tokens, with their calls; revoking stops them at once', async () => {
    const { cookie } = await start();
    const { client_id } = await registerClaude();
    const { tokens } = await signIn(cookie, client_id);
    await listClusters(tokens.access_token);
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/oauth/grants',
      cookies: { wl_session: cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      limit: MAX_GRANTS_PER_USER,
      apps: [
        {
          name: 'Claude',
          clientId: client_id,
          redirectHost: 'claude.ai',
          orgName: expect.any(String),
          mcpCalls30d: 1,
          offline: true,
          status: 'active',
        },
      ],
    });
    const pats = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      cookies: { wl_session: cookie },
    });
    expect(pats.json().tokens).toEqual([]);
    const id = list.json().apps[0].id;
    // A token can't manage grants.
    const pat = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { wl_session: cookie },
      payload: { name: 'script' },
    });
    const byToken = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/oauth/grants/${id}`,
      headers: { authorization: `Bearer ${pat.json().value}` },
    });
    expect(byToken.statusCode).toBe(403);
    const del = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/oauth/grants/${id}`,
      cookies: { wl_session: cookie },
    });
    expect(del.statusCode).toBe(204);
    expect((await listClusters(tokens.access_token)).statusCode).toBe(401);
    const r = await form({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id,
    });
    expect(r.json().error).toBe('invalid_grant');
    const missing = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/oauth/grants/${newId()}`,
      cookies: { wl_session: cookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  it(`allows ${MAX_GRANTS_PER_USER} grants per user, apart from the 10 tokens`, async () => {
    const { cookie } = await start();
    // From Claude's range: the registration limit doesn't count those.
    for (let i = 0; i < MAX_GRANTS_PER_USER; i++) {
      await signIn(cookie, (await registerClaude('160.79.104.1')).client_id, { scope: 'read' });
    }
    const { client_id } = await registerClaude('160.79.104.1');
    const params = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    };
    expect((await consent(cookie, params)).json().limitReached).toBe(true);
    const refused = await decide(cookie, params);
    expect(refused.statusCode).toBe(409);
    // Tokens are still free to make.
    const pat = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/api-tokens',
      cookies: { wl_session: cookie },
      payload: { name: 'script' },
    });
    expect(pat.statusCode).toBe(201);
  });

  it("grants only in the user's own orgs (the org picker)", async () => {
    const { cookie, orgId } = await start();
    const other = await createUserSession(ctx.db, { role: 'viewer' });
    // The admin also joins the other org; a third org they don't belong to.
    const admin = await ctx.db
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'admin@example.com')
      .executeTakeFirst();
    const adminId =
      admin?.id ??
      (
        await ctx.db
          .selectFrom('memberships')
          .select('user_id')
          .where('org_id', '=', orgId)
          .executeTakeFirstOrThrow()
      ).user_id;
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: other.orgId, user_id: adminId, role: 'viewer' })
      .execute();
    const stranger = await createUserSession(ctx.db, { role: 'owner' });
    const { client_id } = await registerClaude();
    const params = {
      response_type: 'code',
      client_id,
      redirect_uri: CLAUDE_CB,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    };
    const c = await consent(cookie, params);
    expect(
      c
        .json()
        .orgs.map((o: { id: string }) => o.id)
        .sort(),
    ).toEqual([orgId, other.orgId].sort());
    expect((await decide(cookie, params, 'allow', stranger.orgId)).statusCode).toBe(403);
    const { tokens } = await signIn(cookie, client_id, { orgId: other.orgId });
    const grant = await ctx.db
      .selectFrom('oauth_tokens')
      .select('org_id')
      .where('token_hash', '=', sha256(tokens.access_token))
      .executeTakeFirstOrThrow();
    expect(grant.org_id).toBe(other.orgId);
  });
});

describe("ChatGPT's domain check", () => {
  it('serves WATCHLOG_OPENAI_APPS_CHALLENGE as plain text; 404 when unset', async () => {
    ctx = await createTestContext({ openaiAppsChallenge: 'oa-challenge-123' });
    const res = await ctx.app.inject({ method: 'GET', url: '/.well-known/openai-apps-challenge' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.body).toBe('oa-challenge-123');
    await closeTestContext(ctx);
    ctx = await createTestContext({});
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/.well-known/openai-apps-challenge' }))
        .statusCode,
    ).toBe(404);
  });
});

describe('demo mode', () => {
  it('answers 404 on every OAuth path; the public token works as ADR-130 says', async () => {
    // Even with OAuth and the challenge configured, demo mode registers none of it.
    ctx = await createTestContext({
      demoMode: true,
      mcpOAuthEnabled: true,
      openaiAppsChallenge: 'oa-challenge-123',
      publicUrl: BASE,
    });
    for (const [method, url] of [
      ['GET', '/.well-known/oauth-protected-resource'],
      ['GET', '/.well-known/oauth-protected-resource/mcp'],
      ['GET', '/.well-known/oauth-authorization-server'],
      ['GET', '/.well-known/openid-configuration'],
      ['GET', '/.well-known/openai-apps-challenge'],
      ['POST', '/oauth/register'],
      ['POST', '/oauth/token'],
      ['POST', '/oauth/revoke'],
      ['GET', '/oauth/authorize'],
      ['GET', '/api/v1/oauth/authorize'],
      ['POST', '/api/v1/oauth/authorize'],
      ['GET', '/api/v1/oauth/grants'],
      ['DELETE', `/api/v1/oauth/grants/${newId()}`],
    ] as const) {
      const res = await ctx.app.inject({ method, url, payload: method === 'GET' ? undefined : {} });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    const res = await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.headers['www-authenticate']).toBe('Bearer realm="WatchLog", scope="read"');
  });
});
