// SPDX-License-Identifier: AGPL-3.0-only
// Connecting an AI app by address (ADR-274), in a real browser at 390 and 1440 px against a
// running dashboard and backend: an app registers (as Claude does), the consent page shows it
// and where it returns, Allow sends the browser back with a code, state and iss, the code
// buys a token that reads the MCP server, and Settings → API tokens lists the app under
// Connected apps. An app that returns only to this computer gets the warning. Every page
// passes the layout checks (no sideways scroll, 12 px text, 44 px targets below 1024).
//
// Needs the web dev server (or WATCHLOG_E2E_URL) with a backend that has OAuth on, and an
// account: WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD. Screenshots go to e2e/screenshots/
// (git-ignored), or to WATCHLOG_E2E_SHOT_DIR.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const SHOT_DIR = process.env.WATCHLOG_E2E_SHOT_DIR
  ? `${process.env.WATCHLOG_E2E_SHOT_DIR.replace(/\/+$/, '')}/`
  : new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(SHOT_DIR, { recursive: true });
const WIDTHS = [390, 1440];
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const LOCAL_CB = 'http://127.0.0.1:43117/callback';
const email = process.env.WATCHLOG_E2E_EMAIL;
const password = process.env.WATCHLOG_E2E_PASSWORD;

async function signIn(api: APIRequestContext) {
  if (!email || !password) throw new Error('set WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD');
  const res = await api.post('/api/v1/auth/login', { data: { email, password } });
  expect(res.ok(), `sign-in: ${res.status()}`).toBeTruthy();
}

async function register(api: APIRequestContext, name: string, redirect: string) {
  const res = await api.post('/oauth/register', {
    data: {
      client_name: name,
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).client_id as string;
}

function request(base: string, clientId: string, redirect: string) {
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: 'read offline_access',
    state: `st-${randomBytes(6).toString('hex')}`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${base}/mcp`,
  });
  return { verifier, query: q, state: q.get('state')! };
}

async function checked(page: Page, name: string, width: number) {
  const problems = await layoutProblems(page);
  await page.screenshot({ path: `${SHOT_DIR}oauth-${name}-${width}.png`, fullPage: true });
  expect(problems, report(name, width, problems)).toEqual([]);
}

for (const width of WIDTHS) {
  test(`an app signs in by address, and is listed under Connected apps (${width} px)`, async ({
    browser,
    baseURL,
  }) => {
    const base = baseURL!.replace(/\/+$/, '');
    const context = await browser.newContext({ ...viewportFor(width), baseURL: base });
    const page = await context.newPage();
    await signIn(page.request);

    // The MCP server points an app without a token at its metadata.
    const mcp = await page.request.post('/mcp', { data: {}, failOnStatusCode: false });
    expect(mcp.status()).toBe(401);
    expect(mcp.headers()['www-authenticate']).toContain(
      `resource_metadata="${base}/.well-known/oauth-protected-resource"`,
    );
    const prm = await (await page.request.get('/.well-known/oauth-protected-resource')).json();
    expect(prm.resource).toBe(`${base}/mcp`);

    const clientId = await register(page.request, 'Claude', CLAUDE_CB);
    const r = request(base, clientId, CLAUDE_CB);
    await page.goto(`/oauth/authorize?${r.query}`);
    await expect(page.getByTestId('oauth-allow')).toBeVisible();
    await expect(page.getByTestId('oauth-redirect-host')).toHaveText('claude.ai');
    await expect(page.getByTestId('oauth-local-warning')).toHaveCount(0);
    await checked(page, 'consent', width);

    // Allow: the browser goes back to the app with the code, its state and the issuer.
    await page.route('https://claude.ai/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the app' }),
    );
    await page.getByTestId('oauth-allow').click();
    await page.waitForURL((u) => u.href.startsWith(CLAUDE_CB));
    const back = new URL(page.url());
    expect(back.searchParams.get('state')).toBe(r.state);
    expect(back.searchParams.get('iss')).toBe(base);
    const tokens = await page.request.post('/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        redirect_uri: CLAUDE_CB,
        client_id: clientId,
        code_verifier: r.verifier,
      },
    });
    expect(tokens.status(), await tokens.text()).toBe(200);
    const { access_token: access } = await tokens.json();
    expect(access).toMatch(/^wl_oat_/);

    // Settings → API tokens: the app under Connected apps.
    await page.goto('/settings?tab=tokens');
    const list = page.getByTestId(width < 768 ? 'connected-app-cards' : 'connected-app-table');
    await expect(list).toContainText('Claude');
    await checked(page, 'connected-apps', width);

    // An app that returns only to this computer: the warning.
    const local = await register(page.request, 'Example CLI', LOCAL_CB);
    await page.goto(`/oauth/authorize?${request(base, local, LOCAL_CB).query}`);
    await expect(page.getByTestId('oauth-local-warning')).toBeVisible();
    await checked(page, 'consent-local', width);
    await page.route('http://127.0.0.1:43117/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the local app' }),
    );
    await page.getByTestId('oauth-deny').click();
    await page.waitForURL((u) => u.href.startsWith(LOCAL_CB));
    expect(new URL(page.url()).searchParams.get('error')).toBe('access_denied');

    // Leave nothing connected behind.
    const { apps } = await (await page.request.get('/api/v1/oauth/grants')).json();
    for (const a of apps as { id: string; status: string }[])
      if (a.status === 'active') await page.request.delete(`/api/v1/oauth/grants/${a.id}`);
    await context.close();
  });
}
