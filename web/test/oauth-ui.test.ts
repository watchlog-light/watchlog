// SPDX-License-Identifier: AGPL-3.0-only
// Connecting an AI app by address (ADR-274): the consent page (the app, where it returns, the
// local-only warning, the org picker, Allow and Deny, the problems), Settings → Connected apps
// (the list, disconnecting, the empty state with "Add to Claude" and ChatGPT's steps), and
// nothing of it where OAuth is off.
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import type { ConnectedApp, OAuthConsentQuestion } from '@watchlog/api-types';
import type { CloudConfig } from '@/api/cloud';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addToClaude,
  addToClaudeUrl,
  appName,
  CHATGPT_STEPS_URL,
  CLAUDE_DIRECTORY_URL,
  connectToChatGpt,
  documentHost,
  mcpUrl,
  monogram,
} from '@/lib/connect';
import { useAuthStore } from '@/stores/auth';
import OAuthConsentPage from '@/views/OAuthConsentPage.vue';
import SettingsPage from '@/views/SettingsPage.vue';
import { mockFetch, problem, USER, type Routes } from './fetch-mock';
import { chooseOption, createPlugins } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const body = () => new DOMWrapper(document.body);
const ORG_B = '01a18f0e-a6c2-71ef-a7b4-42d765746d99';
const QUERY = {
  response_type: 'code',
  client_id: 'wlc_abc',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  scope: 'read offline_access',
  state: 'st-1',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  resource: 'https://watchlog.example.com/mcp',
};
const qs = new URLSearchParams(QUERY).toString();

const question = (over: Partial<OAuthConsentQuestion> = {}): OAuthConsentQuestion => ({
  kind: 'consent',
  client: { name: 'Claude', clientId: 'wlc_abc', registration: 'registered', homepage: null },
  redirect: {
    uri: 'https://claude.ai/api/mcp/auth_callback',
    host: 'claude.ai',
    local: false,
    localOnly: false,
  },
  offline: true,
  resource: 'https://watchlog.example.com/mcp',
  orgs: [{ id: USER.org.id, name: 'Default' }],
  orgId: USER.org.id,
  replaces: false,
  limitReached: false,
  ...over,
});

async function openConsent(routes: Routes) {
  const plugins = await createPlugins(`/oauth/authorize?${qs}`);
  useAuthStore().user = { ...USER };
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
  const { calls } = mockFetch(routes);
  const wrapper = mount(OAuthConsentPage, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { wrapper, calls, assign };
}

describe('connect helpers', () => {
  it("builds Claude's custom connector link with the MCP address encoded", () => {
    const mcp = mcpUrl('https://cloud.watchlog.io/');
    expect(mcp).toBe('https://cloud.watchlog.io/mcp');
    expect(addToClaudeUrl(mcp)).toBe(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WatchLog&connectorUrl=https%3A%2F%2Fcloud.watchlog.io%2Fmcp',
    );
  });

  it("sends WatchLog Cloud to its listing in Claude's directory, any other WatchLog to the form", () => {
    expect(addToClaude('https://cloud.watchlog.io/mcp', true)).toEqual({
      href: 'https://claude.ai/directory/connectors/watchlog',
      directory: true,
    });
    // A self-hosted WatchLog keeps the form with its own address, whatever its address is.
    expect(addToClaude('https://watchlog.example.com/mcp', false)).toEqual({
      href: addToClaudeUrl('https://watchlog.example.com/mcp'),
      directory: false,
    });
    expect(addToClaude('https://cloud.watchlog.io/mcp', false).directory).toBe(false);
    // A Cloud instance elsewhere (a test one): the listing would connect to production.
    expect(addToClaude('http://localhost:4098/mcp', true).directory).toBe(false);
  });

  it("sends Connect to ChatGPT to the docs' steps until a listing is set, then Cloud to it", () => {
    expect(CHATGPT_STEPS_URL).toBe('https://watchlog.io/docs/mcp/#chatgpt');
    // No listing yet (ADR-277): the steps, on Cloud too.
    expect(connectToChatGpt('https://cloud.watchlog.io/mcp', true)).toEqual({
      href: CHATGPT_STEPS_URL,
      directory: false,
    });
    const listing = 'https://chatgpt.com/apps/watchlog';
    expect(connectToChatGpt('https://cloud.watchlog.io/mcp', true, listing)).toEqual({
      href: listing,
      directory: true,
    });
    // Like Claude's: a self-hosted WatchLog, or a Cloud instance elsewhere, keeps the steps.
    expect(connectToChatGpt('https://watchlog.example.com/mcp', false, listing).href).toBe(
      CHATGPT_STEPS_URL,
    );
    expect(connectToChatGpt('http://localhost:4098/mcp', true, listing).directory).toBe(false);
  });

  it("names an app by its own name, else its document's host, and draws one letter", () => {
    expect(documentHost('https://chatgpt.com/oauth/client.json')).toBe('chatgpt.com');
    expect(documentHost('wlc_abc')).toBeNull();
    expect(documentHost('http://insecure.example/doc')).toBeNull();
    const c = { name: null, clientId: 'https://chatgpt.com/oauth/client.json' } as const;
    expect(appName({ ...c, registration: 'document', homepage: null })).toBe('chatgpt.com');
    expect(appName({ ...c, clientId: 'wlc_x', registration: 'registered', homepage: null })).toBe(
      null,
    );
    expect(monogram('claude')).toBe('C');
    expect(monogram('  émile')).toBe('É');
    expect(monogram('🤖 bot')).toBe('?');
    expect(monogram(null)).toBe('?');
  });
});

describe('the consent page', () => {
  it('shows the app, where it returns, what it reads, and allows with the request as sent', async () => {
    const { calls, assign } = await openConsent({
      [`GET /api/v1/oauth/authorize?${qs}`]: { status: 200, body: question() },
      'POST /api/v1/oauth/authorize': {
        status: 200,
        body: { redirectTo: 'https://claude.ai/api/mcp/auth_callback?code=c&state=st-1' },
      },
    });
    expect(body().get('[data-testid="oauth-app"]').text()).toBe('Claude');
    expect(body().text()).toContain('Registered itself with WatchLog');
    expect(body().text()).toContain('Allow Claude to read WatchLog?');
    expect(body().get('[data-testid="oauth-redirect-host"]').text()).toBe('claude.ai');
    expect(body().text()).toContain('Stays connected until you disconnect it.');
    expect(body().text()).toContain('Signed in as ada@example.com');
    // One org: no picker; not local: no warning.
    expect(body().find('[data-testid="oauth-org"]').exists()).toBe(false);
    expect(body().find('[data-testid="oauth-local-warning"]').exists()).toBe(false);
    await body().get('[data-testid="oauth-allow"]').trigger('click');
    await flushPromises();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({ params: QUERY, decision: 'allow', orgId: USER.org.id });
    expect(assign).toHaveBeenCalledWith(
      'https://claude.ai/api/mcp/auth_callback?code=c&state=st-1',
    );
  });

  it('warns about an app that returns only to this computer, and denies', async () => {
    const { calls, assign } = await openConsent({
      [`GET /api/v1/oauth/authorize?${qs}`]: {
        status: 200,
        body: question({
          client: {
            name: null,
            clientId: 'https://tools.example.org/client.json',
            registration: 'document',
            homepage: null,
          },
          redirect: {
            uri: 'http://127.0.0.1:43117/callback',
            host: '127.0.0.1',
            local: true,
            localOnly: true,
          },
          offline: false,
        }),
      },
      'POST /api/v1/oauth/authorize': {
        status: 200,
        body: { redirectTo: 'http://127.0.0.1:43117/callback?error=access_denied' },
      },
    });
    expect(body().get('[data-testid="oauth-app"]').text()).toBe('tools.example.org');
    expect(body().text()).toContain('Described at tools.example.org');
    expect(body().text()).toContain('Then you return to this computer');
    expect(body().get('[data-testid="oauth-local-warning"]').text()).toContain(
      'Allow it only if you started it yourself',
    );
    expect(body().text()).toContain('Asks you again after an hour.');
    await body().get('[data-testid="oauth-deny"]').trigger('click');
    await flushPromises();
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ decision: 'deny' });
    expect(assign).toHaveBeenCalledWith('http://127.0.0.1:43117/callback?error=access_denied');
  });

  it('lets a member of several orgs pick the one the app reads (Cloud)', async () => {
    const { calls } = await openConsent({
      [`GET /api/v1/oauth/authorize?${qs}`]: {
        status: 200,
        body: question({
          orgs: [
            { id: USER.org.id, name: 'Default' },
            { id: ORG_B, name: 'Staging' },
          ],
        }),
      },
      'POST /api/v1/oauth/authorize': { status: 200, body: { redirectTo: 'https://claude.ai/cb' } },
    });
    expect(body().text()).toContain('You belong to 2.');
    await chooseOption(body(), 'oauth-org', 'Staging');
    await body().get('[data-testid="oauth-allow"]').trigger('click');
    await flushPromises();
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ orgId: ORG_B });
  });

  it('goes straight back to the app with an error the backend found', async () => {
    const back = 'https://claude.ai/api/mcp/auth_callback?error=invalid_request&state=st-1';
    const { assign } = await openConsent({
      [`GET /api/v1/oauth/authorize?${qs}`]: {
        status: 200,
        body: { kind: 'redirect', redirectTo: back },
      },
    });
    expect(assign).toHaveBeenCalledWith(back);
    expect(body().find('[data-testid="oauth-allow"]').exists()).toBe(false);
  });

  it("shows a request it can't trust here, sends nothing back, and says when OAuth is off", async () => {
    const msg = "The address this request returns to isn't one the app registered.";
    const bad = await openConsent({ [`GET /api/v1/oauth/authorize?${qs}`]: problem(400, msg) });
    expect(body().get('[data-testid="oauth-problem"]').text()).toContain(msg);
    expect(body().text()).toContain('Nothing was sent back to the app.');
    expect(bad.assign).not.toHaveBeenCalled();
    bad.wrapper.unmount();
    document.body.innerHTML = '';
    await openConsent({ [`GET /api/v1/oauth/authorize?${qs}`]: problem(404, 'Not Found') });
    expect(body().get('[data-testid="oauth-problem"]').text()).toContain(
      'Connecting apps is off here',
    );
  });

  it('at 20 connected apps, offers Deny and the Connected apps list instead of Allow', async () => {
    await openConsent({
      [`GET /api/v1/oauth/authorize?${qs}`]: {
        status: 200,
        body: question({ limitReached: true }),
      },
    });
    expect(body().get('[data-testid="oauth-problem"]').text()).toContain(
      'You have 20 connected apps',
    );
    expect(body().find('[data-testid="oauth-allow"]').exists()).toBe(false);
    expect(body().find('[data-testid="oauth-deny"]').exists()).toBe(true);
  });
});

const app = (over: Partial<ConnectedApp> = {}): ConnectedApp => ({
  id: '01a1b000-0000-7000-8000-000000000001',
  name: 'Claude',
  clientId: 'wlc_abc',
  redirectHost: 'claude.ai',
  orgId: USER.org.id,
  orgName: 'Default',
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  lastUsedAt: new Date(Date.now() - 120_000).toISOString(),
  lastUsedIp: '203.0.113.0',
  lastUsedCountry: 'DE',
  mcpCalls30d: 41,
  offline: true,
  status: 'active',
  revokedAt: null,
  ...over,
});

const CLOUD: CloudConfig = {
  signup: true,
  signupMode: 'public',
  providers: { github: false, google: false },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@watchlog.io',
  sampleUrl: 'https://demo.watchlog.io',
};

async function openSettings(routes: Routes, cloud: CloudConfig | null = null) {
  const plugins = await createPlugins('/settings?tab=tokens');
  useAuthStore().user = { ...USER, role: 'viewer' };
  useAuthStore().cloud = cloud;
  const { calls } = mockFetch({
    'GET /api/v1/api-tokens': { status: 200, body: { tokens: [], limit: 10 } },
    'GET /api/v1/settings/general': { status: 403, body: { status: 403 } },
    ...routes,
  });
  const wrapper = mount(SettingsPage, {
    attachTo: document.body,
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  await flushPromises();
  return { wrapper, calls };
}

describe('Settings → Connected apps', () => {
  it('lists the apps and disconnects one after asking', async () => {
    const { calls } = await openSettings({
      'GET /api/v1/oauth/grants': [
        {
          status: 200,
          body: {
            apps: [
              app(),
              app({
                id: '01a1b000-0000-7000-8000-000000000002',
                name: 'Example CLI',
                redirectHost: null,
                status: 'revoked',
                mcpCalls30d: 0,
              }),
            ],
            limit: 20,
          },
        },
        { status: 200, body: { apps: [app({ status: 'revoked' })], limit: 20 } },
      ],
      'DELETE /api/v1/oauth/grants/01a1b000-0000-7000-8000-000000000001': { status: 204 },
    });
    const table = body().get('[data-testid="connected-app-table"]');
    expect(table.text()).toContain('Claude');
    expect(table.text()).toContain('claude.ai');
    expect(table.text()).toContain('41 calls');
    expect(table.text()).toContain('203.0.113.0 · DE');
    expect(table.text()).toContain('This computer');
    expect(table.text()).toContain('Disconnected');
    // One org: no Organization column.
    expect(table.text()).not.toContain('Organization');
    // Only the live app can be disconnected.
    expect(table.findAll('[data-testid="connected-app-disconnect"]')).toHaveLength(1);
    expect(body().text()).toContain("don't count toward your 10 tokens; you can connect up to 20");
    // The address and Claude's link stay beside the list.
    expect(body().get('[data-testid="add-to-claude"]').attributes('href')).toContain(
      'connectorUrl=http%3A%2F%2Flocalhost%3A3000%2Fmcp',
    );
    await table.get('[data-testid="connected-app-disconnect"]').trigger('click');
    await flushPromises();
    expect(body().text()).toContain('Disconnect Claude?');
    expect(body().text()).toContain('Claude stops reading Default at once.');
    await body().get('[data-testid="connected-app-disconnect-confirm"]').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(body().findAll('[data-testid="connected-app-disconnect"]')).toHaveLength(0);
  });

  it('with none: Connect an AI app, two buttons and the address, and the token list says no token is needed', async () => {
    await openSettings({
      'GET /api/v1/oauth/grants': { status: 200, body: { apps: [], limit: 20 } },
    });
    const add = body().get('[data-testid="add-by-url"]');
    expect(add.get('h3').text()).toBe('Connect an AI app');
    expect(add.text()).toContain('No apps connected yet');
    expect(add.get('[data-testid="mcp-url"]').text()).toBe('http://localhost:3000/mcp');
    const claude = add.get('[data-testid="add-to-claude"]');
    expect(claude.text()).toBe('Add to Claude');
    expect(claude.attributes('target')).toBe('_blank');
    expect(claude.attributes('href')).toBe(addToClaudeUrl('http://localhost:3000/mcp'));
    // Claude's button has a neutral icon, no Claude logo (ADR-277); every icon is decorative.
    expect(claude.findAll('img')).toHaveLength(0);
    expect(claude.findAll('svg').every((i) => i.attributes('aria-hidden') === 'true')).toBe(true);
    const chatgpt = add.get('[data-testid="connect-chatgpt"]');
    expect(chatgpt.text()).toBe('Connect to ChatGPT');
    expect(chatgpt.attributes('href')).toBe(CHATGPT_STEPS_URL);
    expect(chatgpt.attributes('target')).toBe('_blank');
    // OpenAI's Blossom, one file per theme, decorative: the text names the action.
    const marks = chatgpt.findAll('img');
    expect(marks).toHaveLength(2);
    for (const m of marks) {
      expect(m.attributes('alt')).toBe('');
      expect(m.attributes('aria-hidden')).toBe('true');
    }
    expect(marks[0]!.attributes('src')).toContain('openai-blossom-white');
    expect(marks[0]!.classes()).toContain('light:hidden');
    expect(marks[1]!.attributes('src')).toContain('openai-blossom-black');
    expect(marks[1]!.classes()).toContain('light:block');
    expect(body().get('[data-testid="api-tokens-empty"]').text()).toContain('They need no token');
  });

  it("on WatchLog Cloud, Add to Claude opens its listing in Claude's connector directory", async () => {
    await openSettings(
      {
        'GET /api/v1/oauth/grants': { status: 200, body: { apps: [], limit: 20 } },
        'GET /api/v1/settings/general': {
          status: 200,
          body: { publicUrl: 'https://cloud.watchlog.io/', publicUrlSource: 'env' },
        },
      },
      CLOUD,
    );
    const add = body().get('[data-testid="add-by-url"]');
    expect(add.get('[data-testid="mcp-url"]').text()).toBe('https://cloud.watchlog.io/mcp');
    expect(add.get('[data-testid="add-to-claude"]').attributes('href')).toBe(CLAUDE_DIRECTORY_URL);
    // ChatGPT isn't listed yet: its button opens the docs' steps.
    expect(add.get('[data-testid="connect-chatgpt"]').attributes('href')).toBe(CHATGPT_STEPS_URL);
  });

  it('where OAuth is off (404), shows no Connected apps and no "no token needed" hint', async () => {
    await openSettings({ 'GET /api/v1/oauth/grants': problem(404, 'Not Found') });
    expect(body().find('[data-testid="connected-apps"]').exists()).toBe(false);
    expect(body().find('[data-testid="add-to-claude"]').exists()).toBe(false);
    expect(body().find('[data-testid="connect-chatgpt"]').exists()).toBe(false);
    expect(body().get('[data-testid="api-tokens-empty"]').text()).not.toContain(
      'They need no token',
    );
  });
});
