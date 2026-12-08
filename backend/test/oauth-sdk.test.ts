// SPDX-License-Identifier: AGPL-3.0-only
// The official MCP client signs in to WatchLog by URL (ADR-274), the way Claude and ChatGPT
// do: the 401 points it at the resource metadata, it finds the authorization server, registers
// (DCR) or names its client metadata document (CIMD), sends the user to consent with PKCE,
// trades the code (iss checked), and reads with the token: both platforms' clusters.
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
} from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { EgressPolicy } from '../src/lib/egress.js';
import { insertCluster } from '../src/modules/clusters/service.js';
import { CimdFetcher, type CimdHttp } from '../src/modules/oauth/cimd.js';
import { closeTestContext, createTestContext, setupAdmin, type TestContext } from './helpers.js';

let ctx: TestContext;
afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined as unknown as TestContext;
});

const CALLBACK = 'http://127.0.0.1:43117/callback';
const DOC_URL = 'https://assistant.example.org/oauth/client.json';
const doc = {
  client_id: DOC_URL,
  client_name: 'Example Assistant',
  redirect_uris: [CALLBACK],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};

/** The client's side: an in-memory store, and the address it would open in a browser. */
function provider(opts: { cimd: boolean }) {
  const store: {
    client?: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
    tokens?: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
    verifier?: string;
    opened?: URL;
  } = {};
  const p: OAuthClientProvider = {
    get redirectUrl() {
      return CALLBACK;
    },
    ...(opts.cimd ? { clientMetadataUrl: DOC_URL } : {}),
    get clientMetadata() {
      return {
        client_name: 'Example Assistant',
        redirect_uris: [CALLBACK],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    clientInformation: () => store.client,
    saveClientInformation: (c) => {
      store.client = c;
    },
    tokens: () => store.tokens,
    saveTokens: (t) => {
      store.tokens = t;
    },
    redirectToAuthorization: (url) => {
      store.opened = url;
    },
    saveCodeVerifier: (v) => {
      store.verifier = v;
    },
    codeVerifier: () => store.verifier!,
  };
  return { p, store };
}

async function start() {
  const http: CimdHttp = async (url) =>
    url === DOC_URL
      ? new Response(JSON.stringify(doc), { headers: { 'content-type': 'application/json' } })
      : new Response('', { status: 404 });
  ctx = await createTestContext(
    {},
    {
      cimd: new CimdFetcher(
        new EgressPolicy(async () => [{ address: '93.184.216.34', family: 4 }]),
        http,
      ),
    },
  );
  const cookie = await setupAdmin(ctx.app);
  const me = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/me',
    cookies: { wl_session: cookie },
  });
  const orgId = me.json().user.org.id as string;
  await insertCluster(ctx.db, orgId, 'oauth-k8s', 'kubernetes');
  await insertCluster(ctx.db, orgId, 'oauth-fleet', 'server');
  // No public address is set: the MCP server is the address the client connects to.
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  return { cookie, address, host: new URL(address).host };
}

/** The user allows the app on the consent page; where the browser goes next. */
async function allow(cookie: string, host: string, opened: URL) {
  const params = Object.fromEntries(opened.searchParams);
  const page = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/oauth/authorize?${opened.searchParams}`,
    headers: { host },
    cookies: { wl_session: cookie },
  });
  expect(page.statusCode, page.body).toBe(200);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/oauth/authorize',
    headers: { host },
    cookies: { wl_session: cookie },
    payload: { params, decision: 'allow' },
  });
  expect(res.statusCode, res.body).toBe(200);
  return { page: page.json(), back: new URL(res.json().redirectTo) };
}

const text = (r: Awaited<ReturnType<Client['callTool']>>) =>
  (r.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');

describe('the MCP SDK client, signing in by URL', () => {
  for (const cimd of [false, true]) {
    it(`via ${cimd ? 'a client metadata document' : 'dynamic registration'}: consent, then tools on both platforms`, async () => {
      const { cookie, address, host } = await start();
      const mcpUrl = new URL('/mcp', address);
      const { p, store } = provider({ cimd });

      // No token: the server's 401 starts the flow, which ends at the consent page.
      const first = new StreamableHTTPClientTransport(mcpUrl, { authProvider: p });
      const client = new Client({ name: 'oauth-sdk-test', version: '1.0.0' });
      await expect(client.connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
      const opened = store.opened!;
      expect(`${opened.origin}${opened.pathname}`).toBe(`${address}/oauth/authorize`);
      expect(opened.searchParams.get('code_challenge_method')).toBe('S256');
      expect(opened.searchParams.get('resource')).toBe(mcpUrl.href);
      expect(opened.searchParams.get('client_id')).toBe(cimd ? DOC_URL : store.client?.client_id);
      if (!cimd) expect(store.client?.client_id).toMatch(/^wlc_/);

      const { page, back } = await allow(cookie, host, opened);
      expect(page.client.name).toBe('Example Assistant');
      expect(page.client.registration).toBe(cimd ? 'document' : 'registered');
      expect(page.redirect.localOnly).toBe(true);
      expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
      expect(back.searchParams.get('iss')).toBe(address);

      // The client checks state and iss, and trades the code.
      await first.finishAuth(back.searchParams);
      expect(store.tokens?.access_token).toMatch(/^wl_oat_/);
      expect(store.tokens?.token_type.toLowerCase()).toBe('bearer');

      const transport = new StreamableHTTPClientTransport(mcpUrl, { authProvider: p });
      const signedIn = new Client({ name: 'oauth-sdk-test', version: '1.0.0' });
      await signedIn.connect(transport);
      const { tools } = await signedIn.listTools();
      expect(tools.length).toBeGreaterThan(10);
      const clusters = text(await signedIn.callTool({ name: 'list_clusters', arguments: {} }));
      expect(clusters).toContain('oauth-k8s');
      expect(clusters).toContain('oauth-fleet');
      await signedIn.close();

      // Connected apps lists the grant with its client and the call just made.
      const apps = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/oauth/grants',
        cookies: { wl_session: cookie },
      });
      const [app] = apps.json().apps;
      expect(app.name).toBe('Example Assistant');
      expect(app.clientId).toBe(cimd ? DOC_URL : store.client?.client_id);
      expect(app.mcpCalls30d).toBeGreaterThanOrEqual(1);
    });
  }
});
