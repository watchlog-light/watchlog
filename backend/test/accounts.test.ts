// SPDX-License-Identifier: AGPL-3.0-only
// Accounts in Cloud (ADR-175): signup and its checks, email verification, TOTP, sessions,
// the org switcher, invites across orgs and GitHub and Google sign-in. Turnstile, Have I
// Been Pwned and the OAuth providers are mocked through the app's `fetch`; nothing here
// reaches a real service.
import { createHash } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { loadConfig } from '../src/config.js';
import { newId } from '../src/lib/ids.js';
import { hashPassword } from '../src/lib/passwords.js';
import { urlWithoutSecrets } from '../src/lib/redact.js';
import { decryptSecret, encryptSecret } from '../src/lib/secrets.js';
import { sha256 } from '../src/lib/tokens.js';
import {
  emailDomain,
  isBreachedPassword,
  isDisposable,
  loadDisposableDomains,
  verifyTurnstile,
  WindowLimiter,
} from '../src/modules/accounts/checks.js';
import { safeNext } from '../src/modules/accounts/oauth.js';
import { createVerifyToken, orgNameFor, slugFor } from '../src/modules/accounts/service.js';
import { createResetLink } from '../src/modules/users/service.js';
import {
  issueSignupInvite,
  listSignupInvites,
  setSignupMode,
} from '../src/modules/signup-invites/service.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  totpCode,
  totpStep,
} from '../src/modules/accounts/totp.js';
import {
  closeTestContext,
  createTestContext,
  TEST_SECRET_KEY,
  type TestContext,
} from './helpers.js';
import { mailpitMessages, TEST_SMTP_URL } from './support/mock-providers.js';

const BREACHED = 'correct horse battery';
/**
 * Cloudflare's published Turnstile test keys: a site key whose widget always passes, and
 * secrets that always pass, always fail, and say "token already spent". The mock below
 * answers for them as Cloudflare does; no test calls Cloudflare.
 */
const TURNSTILE_TEST = {
  siteKey: '1x00000000000000000000AA',
  pass: '1x0000000000000000000000000000000AA',
  fail: '2x0000000000000000000000000000000AA',
  spent: '3x0000000000000000000000000000000AA',
};
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();

interface Mock {
  fetch: typeof fetch;
  calls: { url: string; body?: string }[];
  hibpDown: boolean;
  github: Record<string, { id: number; email: string; verified: boolean }>;
  google: Record<string, { sub: string; email: string; verified: boolean }>;
}

/** Turnstile, HIBP, GitHub and Google, answered locally. */
function mockServices(): Mock {
  const m: Mock = {
    calls: [],
    hibpDown: false,
    github: {
      'gh-alice': { id: 101, email: 'alice@example.com', verified: true },
      'gh-bob': { id: 202, email: 'bob@example.com', verified: true },
      'gh-unverified': { id: 303, email: 'eve@example.com', verified: false },
    },
    google: {
      'g-carol': { sub: 'g-1', email: 'carol@example.com', verified: true },
      'g-unverified': { sub: 'g-2', email: 'dan@example.com', verified: false },
      'g-alice': { sub: 'g-3', email: 'Alice@Example.com', verified: true },
      'g-bob': { sub: 'g-4', email: 'BOB@example.com', verified: true },
    },
    fetch: async (input, init) => {
      const url = String(input);
      const body = init?.body ? String(init.body) : undefined;
      m.calls.push({ url, body });
      const json = (v: unknown, status = 200) =>
        new Response(JSON.stringify(v), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.startsWith('https://api.pwnedpasswords.com/range/')) {
        if (m.hibpDown) throw new Error('timeout');
        const h = sha1(BREACHED);
        const prefix = url.slice(-5);
        return new Response(
          prefix === h.slice(0, 5)
            ? `0000000000000000000000000000000000A:0\r\n${h.slice(5)}:42`
            : 'X:1',
        );
      }
      if (url.startsWith('https://challenges.cloudflare.com/')) {
        const sent = new URLSearchParams(body);
        const response = sent.get('response');
        if (response === 'boom') throw new Error('unreachable');
        // Cloudflare's own test secrets answer the same for any token.
        if (sent.get('secret') === TURNSTILE_TEST.pass) return json({ success: true });
        if (sent.get('secret') === TURNSTILE_TEST.fail) {
          return json({ success: false, 'error-codes': ['invalid-input-response'] });
        }
        if (sent.get('secret') === TURNSTILE_TEST.spent) {
          return json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
        }
        return json({ success: response === 'good' });
      }
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const code = auth.replace('Bearer at-', '');
      if (url === 'https://github.com/login/oauth/access_token') {
        const c = new URLSearchParams(body).get('code')!;
        return json({ access_token: `at-${c}` });
      }
      if (url === 'https://api.github.com/user') {
        const u = m.github[code]!;
        return json({ id: u.id, login: code, name: null });
      }
      if (url === 'https://api.github.com/user/emails') {
        const u = m.github[code]!;
        return json([
          { email: 'other@example.com', primary: false, verified: true },
          { email: u.email, primary: true, verified: u.verified },
        ]);
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return json({ access_token: `at-${new URLSearchParams(body).get('code')}` });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        const u = m.google[code]!;
        return json({ sub: u.sub, email: u.email, email_verified: u.verified, name: 'Carol' });
      }
      return new Response('not mocked', { status: 599 });
    },
  };
  return m;
}

const CLOUD: Partial<Config> = { edition: 'cloud', cookieSecure: 'always' };
const OAUTH = {
  github: { clientId: 'gh-id', clientSecret: 'gh-secret' },
  google: { clientId: 'g-id', clientSecret: 'g-secret' },
};

let ctx: TestContext;
let mock: Mock;
let ip = 0;
/** Each signup from its own address, so the per-address limit doesn't interfere. */
const nextIp = () => `10.0.${Math.floor(++ip / 250)}.${(ip % 250) + 1}`;

async function cloudContext(accounts: Partial<Config['accounts']> = {}) {
  mock = mockServices();
  ctx = await createTestContext(
    {
      ...CLOUD,
      accounts: {
        turnstile: {},
        supportEmail: 'support@watchlog.io',
        sampleUrl: 'https://demo.watchlog.io',
        ...accounts,
      },
    },
    { fetch: mock.fetch },
  );
  return ctx;
}

afterEach(async () => {
  if (ctx) await closeTestContext(ctx);
  ctx = undefined as unknown as TestContext;
});

const cookieOf = (res: LightMyRequestResponse, name = 'wl_session') =>
  res.cookies.find((c) => c.name === name);

async function signup(
  email: string,
  extra: Record<string, unknown> = {},
  remoteAddress = nextIp(),
) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    remoteAddress,
    payload: { email, password: 'a long enough password', ...extra },
  });
}

async function signedUp(email: string) {
  const res = await signup(email);
  expect(res.statusCode, res.body).toBe(201);
  const cookie = cookieOf(res)!.value;
  const user = await ctx.db
    .selectFrom('users')
    .selectAll()
    .where('email', '=', email)
    .executeTakeFirstOrThrow();
  return { cookie, user };
}

const call = (
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  cookie?: string,
  payload?: object,
  extra: object = {},
) =>
  ctx.app.inject({
    method,
    url,
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    ...(payload ? { payload } : {}),
    ...extra,
  });

// ------------------------------------------------------------------------------- pieces

describe('the checks, alone', () => {
  it('HIBP sends only the first 5 characters of the SHA-1, and finds the suffix', async () => {
    const m = mockServices();
    expect(await isBreachedPassword(m.fetch, BREACHED)).toBe(true);
    expect(await isBreachedPassword(m.fetch, 'something nobody uses 7781')).toBe(false);
    for (const c of m.calls) {
      expect(c.url).toMatch(/\/range\/[0-9A-F]{5}$/);
      expect(c.url).not.toContain(sha1(BREACHED).slice(5));
    }
    m.hibpDown = true;
    expect(await isBreachedPassword(m.fetch, BREACHED)).toBeNull();
  });

  it('Turnstile: off without a secret, fails closed when Cloudflare is unreachable', async () => {
    const m = mockServices();
    expect(await verifyTurnstile(m.fetch, undefined, undefined, undefined)).toBe(true);
    expect(m.calls).toEqual([]);
    expect(await verifyTurnstile(m.fetch, 's', undefined, undefined)).toBe(false);
    expect(await verifyTurnstile(m.fetch, 's', 'good', '1.2.3.4')).toBe(true);
    expect(await verifyTurnstile(m.fetch, 's', 'bad', undefined)).toBe(false);
    expect(await verifyTurnstile(m.fetch, 's', 'boom', undefined)).toBe(false);
    const sent = new URLSearchParams(m.calls[0]!.body);
    expect(sent.get('secret')).toBe('s');
    expect(sent.get('remoteip')).toBe('1.2.3.4');
  });

  it('disposable domains: built in, subdomains, and a file that adds more', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wl-disposable-'));
    const file = join(dir, 'domains.txt');
    writeFileSync(file, '# extra\nthrowaway.test\n\n  Burner.Example  # trailing\n');
    const d = loadDisposableDomains(file);
    expect(isDisposable(d, 'x@mailinator.com')).toBe(true);
    expect(isDisposable(d, 'x@eu.mailinator.com')).toBe(true);
    expect(isDisposable(d, 'x@throwaway.test')).toBe(true);
    expect(isDisposable(d, 'x@burner.example')).toBe(true);
    expect(isDisposable(d, 'x@example.com')).toBe(false);
    expect(emailDomain('A@Example.COM')).toBe('example.com');
  });

  it('a window limiter counts per key and forgets after its window', () => {
    const l = new WindowLimiter(2, 1000);
    expect(l.hit('a', 0)).toBe(true);
    expect(l.hit('a', 10)).toBe(true);
    expect(l.full('a', 20)).toBe(true);
    expect(l.hit('a', 20)).toBe(false);
    expect(l.hit('b', 20)).toBe(true);
    expect(l.hit('a', 1000)).toBe(true);
  });

  it('org names and slugs come from the local part', () => {
    expect(orgNameFor('Jane.Doe+ops@example.com')).toBe('Jane.Doe+ops');
    expect(slugFor('Jane.Doe+ops')).toBe('jane-doe-ops');
    expect(slugFor('---')).toBe('org');
  });

  it('TOTP: ±1 step, and the secret is bound to its user', () => {
    const key = Buffer.from(TEST_SECRET_KEY, 'base64');
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const now = 1_800_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(totpStep(secret, totpCode(secret, now), now)).toBe(step);
    expect(totpStep(secret, totpCode(secret, now - 30_000), now)).toBe(step - 1);
    expect(totpStep(secret, totpCode(secret, now + 30_000), now)).toBe(step + 1);
    expect(totpStep(secret, totpCode(secret, now + 90_000), now)).toBeNull();
    expect(totpStep(secret, 'abcdef', now)).toBeNull();
    const ct = encryptTotpSecret(key, 'user-a', secret);
    expect(decryptTotpSecret(key, 'user-a', ct)).toBe(secret);
    expect(() => decryptTotpSecret(key, 'user-b', ct)).toThrow();
    expect(() => decryptSecret(key, ct)).toThrow();
    expect(encryptSecret(key, 'x')).not.toBe(ct);
  });

  it('only paths on this site are followed after OAuth', () => {
    expect(safeNext('/clusters')).toBe('/clusters');
    // An MCP app's consent page comes back whole after signing in (ADR-274).
    const consent = `/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: 'https://chatgpt.com/oauth/client.json',
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      scope: 'read offline_access',
      state: 's'.repeat(600),
      code_challenge: 'c'.repeat(43),
      code_challenge_method: 'S256',
      resource: 'https://cloud.watchlog.io/mcp',
    })}`;
    expect(consent.length).toBeGreaterThan(512);
    expect(safeNext(consent)).toBe(consent);
    expect(safeNext(`/${'x'.repeat(2048)}`)).toBeUndefined();
    expect(safeNext('//evil.example')).toBeUndefined();
    expect(safeNext('https://evil.example')).toBeUndefined();
    expect(safeNext('/\\evil')).toBeUndefined();
    // SR-7: what browsers turn into another origin, raw or percent-encoded.
    for (const bad of [
      '/\t/evil.com',
      '/%09/evil.com',
      '/\n/evil.com',
      '/%0a/evil.com',
      '/\r//evil.com',
      '/%2F/evil.com',
      '/%2f%2fevil.com',
      '%2F%2Fevil.com',
      '/%5Cevil.com',
      '\\/evil.com',
      '/\u0000/evil.com',
      '/%00/evil.com',
      '/\u007f/evil.com',
      'https:evil.com',
      'javascript:alert(1)',
      ' /clusters',
      '/%E0%A4%A',
      '/'.padEnd(2049, 'x'),
    ]) {
      expect(safeNext(bad), JSON.stringify(bad)).toBeUndefined();
    }
    expect(safeNext('/clusters/abc?tab=nodes#top')).toBe('/clusters/abc?tab=nodes#top');
    expect(safeNext('/a/../settings')).toBe('/settings');
    expect(safeNext('/search?q=a%20b')).toBe('/search?q=a%20b');
  });

  it('config: Cloud cookies are always Secure; OAuth needs both id and secret', () => {
    const base = {
      DATABASE_URL: 'postgres://app@h/db',
      DATABASE_SYSTEM_URL: 'postgres://owner@h/db',
      WATCHLOG_SECRET_KEY: TEST_SECRET_KEY,
      WATCHLOG_EDITION: 'cloud',
      WATCHLOG_PUBLIC_URL: 'https://cloud.watchlog.example',
    };
    // SR-13: Cloud never builds links from the request's Host.
    expect(() => loadConfig({ ...base, WATCHLOG_PUBLIC_URL: undefined })).toThrow(
      /WATCHLOG_PUBLIC_URL is required/,
    );
    const c = loadConfig(base);
    expect(c.cookieSecure).toBe('always');
    expect(c.accounts).toEqual({
      turnstile: {},
      github: undefined,
      google: undefined,
      supportEmail: 'support@watchlog.io',
      sampleUrl: 'https://demo.watchlog.io',
    });
    expect(() => loadConfig({ ...base, WATCHLOG_COOKIE_SECURE: 'auto' })).toThrow(/Secure/);
    expect(() => loadConfig({ ...base, WATCHLOG_GITHUB_CLIENT_ID: 'x' })).toThrow(/together/);
    expect(
      loadConfig({
        ...base,
        WATCHLOG_GOOGLE_CLIENT_ID: 'i',
        WATCHLOG_GOOGLE_CLIENT_SECRET: 's',
        TURNSTILE_SECRET_KEY: 't',
        TURNSTILE_SITE_KEY: 'k',
      }).accounts,
    ).toMatchObject({
      google: { clientId: 'i', clientSecret: 's' },
      turnstile: { secretKey: 't', siteKey: 'k' },
    });
    // Community keeps 0.5.0's per-request Secure.
    expect(loadConfig({ ...base, WATCHLOG_EDITION: undefined }).cookieSecure).toBe('auto');
  });
});

// ------------------------------------------------------------------------------- signup

describe('signup', () => {
  it('creates the user, an org named after the local part, an Owner and Free entitlements', async () => {
    await cloudContext();
    const res = await signup('Jane.Doe@Example.com');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ accepted: true, verificationSent: false });
    const c = cookieOf(res)!;
    expect(c.secure).toBe(true);
    expect(c.httpOnly).toBe(true);
    const me = await call('GET', '/api/v1/me', c.value);
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'jane.doe@example.com',
      name: 'jane.doe',
      role: 'owner',
      org: { name: 'jane.doe', slug: 'jane-doe', plan: 'free' },
    });
    const ent = await ctx.db
      .selectFrom('entitlements')
      .selectAll()
      .where('org_id', '=', me.json().user.org.id)
      .executeTakeFirstOrThrow();
    expect(ent).toMatchObject({ plan: 'free', source: 'signup' });
    const tokens = await ctx.db.selectFrom('email_tokens').selectAll().execute();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.email).toBe('jane.doe@example.com');
    // A second "jane.doe" gets its own slug.
    const again = await signup('jane.doe@other.example');
    expect(again.statusCode).toBe(201);
    const slugs = await ctx.db
      .selectFrom('orgs')
      .select('slug')
      .where('name', '=', 'jane.doe')
      .execute();
    expect(new Set(slugs.map((s) => s.slug)).size).toBe(2);
  });

  it('answers the same for an existing address, starts no session and makes no account', async () => {
    await cloudContext();
    const first = await signup('taken@example.com');
    const second = await signup('taken@example.com', { password: 'another long password' });
    expect(second.statusCode).toBe(first.statusCode);
    expect(second.json()).toEqual(first.json());
    expect(cookieOf(second)).toBeUndefined();
    const n = await ctx.db
      .selectFrom('users')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('email', '=', 'taken@example.com')
      .executeTakeFirstOrThrow();
    expect(Number(n.n)).toBe(1);
  });

  it('refuses a breached password, and goes on when HIBP is down', async () => {
    await cloudContext();
    const bad = await signup('b@example.com', { password: BREACHED });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('password-breached');
    mock.hibpDown = true;
    expect((await signup('b@example.com', { password: BREACHED })).statusCode).toBe(201);
  });

  it('refuses disposable addresses and short passwords', async () => {
    await cloudContext();
    const res = await signup('x@yopmail.com');
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('email-disposable');
    expect((await signup('x@example.com', { password: 'short' })).statusCode).toBe(400);
  });

  it('limits signups to 5 an hour per address and 20 a day per email domain', async () => {
    await cloudContext();
    for (let i = 0; i < 5; i++) {
      expect((await signup(`ip${i}@example.com`, {}, '10.9.9.9')).statusCode).toBe(201);
    }
    const sixth = await signup('ip5@example.com', {}, '10.9.9.9');
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().code).toBe('rate-limited');
    for (let i = 0; i < 20; i++) {
      expect((await signup(`d${i}@busy.example`)).statusCode).toBe(201);
    }
    expect((await signup('d20@busy.example')).statusCode).toBe(429);
  });

  it('checks Turnstile when it is on, and the config endpoint shows its site key', async () => {
    await cloudContext({ turnstile: { secretKey: 'sec', siteKey: 'site' }, ...OAUTH });
    const cfg = await call('GET', '/api/v1/auth/config');
    expect(cfg.json()).toEqual({
      signup: true,
      signupMode: 'public',
      providers: { github: true, google: true },
      turnstileSiteKey: 'site',
      passwordMinLength: 10,
      verifyGraceDays: 7,
      supportEmail: 'support@watchlog.io',
      sampleUrl: 'https://demo.watchlog.io',
    });
    expect((await signup('t@example.com')).json().code).toBe('turnstile-failed');
    expect((await signup('t@example.com', { turnstileToken: 'bad' })).statusCode).toBe(400);
    expect((await signup('t@example.com', { turnstileToken: 'good' })).statusCode).toBe(201);
    // Reset asks for it too: a refused token ends there; without one, the strict fallback
    // (0.9.10) lets it through to the mail check (no SMTP in this test: 409).
    const reset = (extra: object = {}) =>
      call('POST', '/api/v1/auth/forgot-password', undefined, { email: 't@example.com', ...extra });
    const refused = await reset({ turnstileToken: 'bad' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('turnstile-failed');
    expect((await reset()).statusCode).toBe(409);
  });

  it('the config endpoint hides providers that are not set up', async () => {
    await cloudContext({ turnstile: { siteKey: 'only-site' } });
    expect((await call('GET', '/api/v1/auth/config')).json()).toMatchObject({
      providers: { github: false, google: false },
      turnstileSiteKey: null,
    });
    const start = await call('GET', '/api/v1/auth/oauth/github/start');
    expect(start.statusCode).toBe(404);
    expect(start.json().code).toBe('oauth-disabled');
  });
});

// ------------------------------------------------------------------- email verification

describe('email verification', () => {
  it('with the code from the email (ADR-220): 15 minutes, 5 wrong tries, only the newest email’s', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('code@example.com');
    const code = (c: string, k = cookie) =>
      call('POST', '/api/v1/auth/verify-email/code', k, { code: c });
    // Signed in only.
    const anon = await code('123456', '');
    expect(anon.statusCode, anon.body).toBe(401);
    // An older email's code stops working when a new email goes out.
    const first = await createVerifyToken(ctx.db, user.id, user.email);
    const second = await createVerifyToken(ctx.db, user.id, user.email);
    const wrong = first.code === second.code ? '000000' : first.code;
    const refused = await code(wrong);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('code-invalid');
    // Spaced as the email shows it.
    const ok = await code(`${second.code.slice(0, 3)} ${second.code.slice(3)}`);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ verified: true });
    const row = await ctx.db
      .selectFrom('users')
      .select('email_verified_at')
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.email_verified_at).not.toBeNull();
    expect((await code(second.code)).json().code).toBe('already-verified');
  });

  it('a code dies after 15 minutes or 5 wrong tries; the link in the same email still works', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('tries@example.com');
    const code = (c: string) => call('POST', '/api/v1/auth/verify-email/code', cookie, { code: c });
    const old = await createVerifyToken(
      ctx.db,
      user.id,
      user.email,
      new Date(Date.now() - 16 * 60_000),
    );
    const late = await code(old.code);
    expect(late.statusCode).toBe(410);
    expect(late.json().code).toBe('code-expired');
    const fresh = await createVerifyToken(ctx.db, user.id, user.email);
    const bad = fresh.code === '999999' ? '999998' : '999999';
    for (let i = 0; i < 4; i++) expect((await code(bad)).json().code).toBe('code-invalid');
    expect((await code(bad)).json().code).toBe('code-expired');
    // The fifth wrong try ended it: even the right code is refused now.
    expect((await code(fresh.code)).json().code).toBe('code-expired');
    expect(
      (await call('POST', '/api/v1/auth/verify-email', undefined, { token: fresh.token }))
        .statusCode,
    ).toBe(200);
  });

  it('the verification email carries the code in its subject and a link', async () => {
    await cloudContext();
    const { user } = await signedUp('subject@example.com');
    const { code, token } = await createVerifyToken(ctx.db, user.id, user.email);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(token.length).toBeGreaterThanOrEqual(20);
    const stored = await ctx.db
      .selectFrom('email_tokens')
      .select(['code_hash', 'code_expires_at'])
      .where('token_hash', '=', sha256(token))
      .executeTakeFirstOrThrow();
    // A hash, never the code.
    expect(stored.code_hash!.toString('utf8')).not.toContain(code);
    expect(stored.code_expires_at!.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  });

  it('verifies once with the link, and the link is single-use and expires', async () => {
    await cloudContext();
    const { user } = await signedUp('v@example.com');
    const { token } = await createVerifyToken(ctx.db, user.id, user.email);
    const ok = await call('POST', '/api/v1/auth/verify-email', undefined, { token });
    expect(ok.statusCode, ok.body).toBe(200);
    const row = await ctx.db
      .selectFrom('users')
      .select('email_verified_at')
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.email_verified_at).not.toBeNull();
    const again = await call('POST', '/api/v1/auth/verify-email', undefined, { token });
    expect(again.json().code).toBe('invalid-token');
    const { token: old } = await createVerifyToken(ctx.db, user.id, user.email);
    await ctx.db
      .updateTable('email_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('token_hash', '=', sha256(old))
      .execute();
    expect(
      (await call('POST', '/api/v1/auth/verify-email', undefined, { token: old })).statusCode,
    ).toBe(410);
  });

  it('after 7 days unverified, the account can sign in only to verify', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('late@example.com');
    expect((await call('GET', '/api/v1/clusters', cookie)).statusCode).toBe(200);
    await ctx.db
      .updateTable('users')
      .set({ created_at: new Date(Date.now() - 8 * 86_400_000) })
      .where('id', '=', user.id)
      .execute();
    const blocked = await call('GET', '/api/v1/clusters', cookie);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().type).toBe('urn:watchlog:problem:email-verification-required');
    const account = await call('GET', '/api/v1/auth/account', cookie);
    expect(account.statusCode).toBe(200);
    expect(account.json()).toMatchObject({
      emailVerified: false,
      restriction: 'email-verification-required',
      password: true,
    });
    // Resend works for a restricted session, 3 times an hour.
    for (let i = 0; i < 3; i++) {
      expect((await call('POST', '/api/v1/auth/verify-email/resend', cookie, {})).statusCode).toBe(
        202,
      );
    }
    const fourth = await call('POST', '/api/v1/auth/verify-email/resend', cookie, {});
    expect(fourth.statusCode).toBe(429);
    const { token } = await createVerifyToken(ctx.db, user.id, user.email);
    await call('POST', '/api/v1/auth/verify-email', undefined, { token });
    expect((await call('GET', '/api/v1/clusters', cookie)).statusCode).toBe(200);
    expect((await call('POST', '/api/v1/auth/verify-email/resend', cookie, {})).json().code).toBe(
      'already-verified',
    );
  });
});

// -------------------------------------------------------------------------------- TOTP

describe('TOTP', () => {
  async function enable(cookie: string) {
    const setup = await call('POST', '/api/v1/auth/2fa/setup', cookie);
    expect(setup.statusCode, setup.body).toBe(200);
    const { secret, uri } = setup.json();
    expect(uri).toMatch(/^otpauth:\/\/totp\/WatchLog:.*secret=/);
    const bad = await call('POST', '/api/v1/auth/2fa/enable', cookie, { code: '000000' });
    expect(bad.json().code).toBe('mfa-invalid');
    const on = await call('POST', '/api/v1/auth/2fa/enable', cookie, { code: totpCode(secret) });
    expect(on.statusCode, on.body).toBe(200);
    return { secret: secret as string, res: on };
  }

  async function login(email: string, password = 'a long enough password') {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
  }

  it('turns on with a code, rotates the session, and stores the secret encrypted', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('t@example.com');
    const { secret, res } = await enable(cookie);
    expect(res.json().recoveryCodes).toHaveLength(10);
    const rotated = cookieOf(res)!.value;
    expect(rotated).not.toBe(cookie);
    expect((await call('GET', '/api/v1/me', cookie)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/me', rotated)).statusCode).toBe(200);
    const row = await ctx.db
      .selectFrom('users')
      .select(['totp_secret'])
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.totp_secret).toMatch(/^v1:/);
    expect(row.totp_secret).not.toContain(secret);
    const s = await ctx.db
      .selectFrom('sessions')
      .select('mfa_passed_at')
      .where('token_hash', '=', sha256(rotated))
      .executeTakeFirstOrThrow();
    expect(s.mfa_passed_at).not.toBeNull();
    const codes = await ctx.db
      .selectFrom('recovery_codes')
      .selectAll()
      .where('user_id', '=', user.id)
      .execute();
    expect(codes).toHaveLength(10);
    expect(JSON.stringify(codes)).not.toContain(res.json().recoveryCodes[0]);
  });

  it('sign-in asks for the code; a used step is not accepted twice; recovery codes work once', async () => {
    await cloudContext();
    const { cookie } = await signedUp('m@example.com');
    const { secret, res } = await enable(cookie);
    const recovery = res.json().recoveryCodes as string[];

    const first = await login('m@example.com');
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ mfaRequired: true });
    expect(cookieOf(first)).toBeUndefined();
    const pending = cookieOf(first, 'wl_mfa')!;
    expect(pending.httpOnly).toBe(true);
    // The pending session is not signed in.
    expect((await call('GET', '/api/v1/me', pending.value)).statusCode).toBe(401);
    const verify = (code: string, mfa = pending.value) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/2fa/verify',
        cookies: { wl_mfa: mfa },
        payload: { code },
      });
    // The step the setup used is spent.
    expect((await verify(totpCode(secret))).json().code).toBe('mfa-invalid');
    const next = totpCode(secret, Date.now() + 30_000);
    const ok = await verify(next);
    expect(ok.statusCode, ok.body).toBe(200);
    const full = cookieOf(ok)!.value;
    expect((await call('GET', '/api/v1/me', full)).statusCode).toBe(200);
    expect((await call('GET', '/api/v1/auth/sessions', full)).json().sessions[0].mfa).toBe(true);

    const second = cookieOf(await login('m@example.com'), 'wl_mfa')!.value;
    expect((await verify(next, second)).json().code).toBe('mfa-invalid');
    expect((await verify(recovery[0]!, second)).statusCode).toBe(200);
    const third = cookieOf(await login('m@example.com'), 'wl_mfa')!.value;
    expect((await verify(recovery[0]!, third)).json().code).toBe('mfa-invalid');
    // Five wrong codes end the pending session.
    for (let i = 0; i < 4; i++) await verify('111111', third);
    const gone = await verify(recovery[1]!, third);
    expect(gone.statusCode).toBe(401);
  });

  it('a reset link with 2FA on sets the password, ends every session, and asks for the code (SR-2)', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('r@example.com');
    const { secret, res } = await enable(cookie);
    const before = cookieOf(res)!.value;
    // Whoever reads the mailbox has the link; it must not be enough on its own.
    const { token } = await createResetLink(ctx.db, {
      userId: user.id,
      via: 'email',
      createdBy: null,
    });
    const reset = await call('POST', `/api/v1/password-resets/${token}`, undefined, {
      password: 'another long password',
    });
    expect(reset.statusCode, reset.body).toBe(202);
    expect(reset.json()).toEqual({ mfaRequired: true });
    expect(cookieOf(reset)).toBeUndefined();
    const pending = cookieOf(reset, 'wl_mfa')!.value;
    expect((await call('GET', '/api/v1/me', pending)).statusCode).toBe(401);
    // Every session the account had ended with the reset.
    expect((await call('GET', '/api/v1/me', before)).statusCode).toBe(401);
    const ok = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/2fa/verify',
      cookies: { wl_mfa: pending },
      payload: { code: totpCode(secret, Date.now() + 30_000) },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await call('GET', '/api/v1/me', cookieOf(ok)!.value)).statusCode).toBe(200);
    // The new password works (and asks for the code too).
    expect((await login('r@example.com', 'another long password')).statusCode).toBe(202);
  });

  it('a reset refuses a breached password, as signup does (SR-12)', async () => {
    await cloudContext();
    const { user } = await signedUp('b@example.com');
    const { token } = await createResetLink(ctx.db, {
      userId: user.id,
      via: 'email',
      createdBy: null,
    });
    const res = await call('POST', `/api/v1/password-resets/${token}`, undefined, {
      password: BREACHED,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('password-breached');
    // The link still works for a good password.
    const ok = await call('POST', `/api/v1/password-resets/${token}`, undefined, {
      password: 'a much better password',
    });
    expect(ok.statusCode).toBe(200);
  });

  it("an Admin's reset link doesn't exist in Cloud: 404, nothing made (SR-1)", async () => {
    await cloudContext();
    const owner = await signedUp('boss@example.com');
    const member = await signedUp('member@example.com');
    const orgId = (await call('GET', '/api/v1/me', owner.cookie)).json().user.org.id as string;
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: orgId, user_id: member.user.id, role: 'viewer' })
      .execute();
    const res = await call('POST', `/api/v1/users/${member.user.id}/reset-link`, owner.cookie);
    expect(res.statusCode).toBe(404);
    const n = await sql<{ n: string }>`SELECT count(*) AS n FROM password_resets`.execute(ctx.db);
    expect(n.rows[0]!.n).toBe('0');
  });

  it("locks the account's 2FA after 10 wrong codes across sign-ins; a right password never resets it (SR-6)", async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('g@example.com');
    const { secret } = await enable(cookie);
    // From many addresses, as an attacker would (the per-address limit isn't the point).
    const verify = (mfa: string, code: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/2fa/verify',
        remoteAddress: nextIp(),
        cookies: { wl_mfa: mfa },
        payload: { code },
      });
    const pendingOf = async () => cookieOf(await login('g@example.com'), 'wl_mfa')!.value;
    // Four wrong codes per sign-in (the fifth would end the step), three sign-ins: the
    // count goes on across them.
    let wrong = 0;
    let last;
    while (wrong < 10) {
      const mfa = await pendingOf();
      for (let i = 0; i < 4 && wrong < 10; i++, wrong++) last = await verify(mfa, '000000');
    }
    expect(last!.json().code).toBe('mfa-invalid');
    const row = await ctx.db
      .selectFrom('users')
      .select(['mfa_failures', 'mfa_locked_until'])
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.mfa_failures).toBe(10);
    expect(row.mfa_locked_until!.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    // Locked: even the right code is refused, and isn't spent.
    const code = totpCode(secret, Date.now() + 30_000);
    const locked = await verify(await pendingOf(), code);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('mfa-locked');
    // Once the lock has passed, the right code signs in and the count starts again.
    await ctx.db
      .updateTable('users')
      .set({ mfa_locked_until: new Date(Date.now() - 1000) })
      .where('id', '=', user.id)
      .execute();
    const ok = await verify(await pendingOf(), code);
    expect(ok.statusCode, ok.body).toBe(200);
    const after = await ctx.db
      .selectFrom('users')
      .select(['mfa_failures', 'mfa_locked_until'])
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(after).toEqual({ mfa_failures: 0, mfa_locked_until: null });
  });

  it('is required for Owners of a billed org before anything else, and stays on', async () => {
    await cloudContext();
    const { cookie, user } = await signedUp('owner@paid.example');
    const org = await ctx.db
      .selectFrom('memberships')
      .select('org_id')
      .where('user_id', '=', user.id)
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable('entitlements')
      .set({ plan: 'pro', source: 'billing', pro_features: true })
      .where('org_id', '=', org.org_id)
      .execute();
    const blocked = await call('GET', '/api/v1/clusters', cookie);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().type).toBe('urn:watchlog:problem:mfa-setup-required');
    expect((await call('GET', '/api/v1/auth/account', cookie)).json()).toMatchObject({
      restriction: 'mfa-setup-required',
      mfa: { enabled: false, required: true },
    });
    const { secret, res } = await enable(cookie);
    const rotated = cookieOf(res)!.value;
    expect((await call('GET', '/api/v1/clusters', rotated)).statusCode).toBe(200);
    const off = await call('POST', '/api/v1/auth/2fa/disable', rotated, {
      code: totpCode(secret, Date.now() + 30_000),
    });
    expect(off.statusCode).toBe(409);
    expect(off.json().code).toBe('mfa-required');
  });

  it('turns off with a code when it is optional', async () => {
    await cloudContext();
    const { cookie } = await signedUp('opt@example.com');
    const { secret, res } = await enable(cookie);
    const rotated = cookieOf(res)!.value;
    const newCodes = await call('POST', '/api/v1/auth/2fa/recovery-codes', rotated, {
      code: totpCode(secret, Date.now() + 30_000),
    });
    expect(newCodes.json().recoveryCodes).toHaveLength(10);
    const off = await call('POST', '/api/v1/auth/2fa/disable', rotated, {
      code: newCodes.json().recoveryCodes[0],
    });
    expect(off.statusCode, off.body).toBe(204);
    expect((await login('opt@example.com')).statusCode).toBe(200);
  });
});

// ------------------------------------------------------------------- sessions and orgs

describe('sessions and orgs', () => {
  it('lists and revokes your own sessions; another user’s is 404', async () => {
    await cloudContext();
    const a = await signedUp('sa@example.com');
    const b = await signedUp('sb@example.com');
    const second = cookieOf(
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'sa@example.com', password: 'a long enough password' },
      }),
    )!.value;
    const list = (await call('GET', '/api/v1/auth/sessions', a.cookie)).json().sessions;
    expect(list).toHaveLength(2);
    expect(list.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    const other = list.find((s: { current: boolean }) => !s.current);
    // B can't end A's session.
    expect((await call('DELETE', `/api/v1/auth/sessions/${other.id}`, b.cookie)).statusCode).toBe(
      404,
    );
    expect((await call('GET', '/api/v1/me', second)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/v1/auth/sessions/${other.id}`, a.cookie)).statusCode).toBe(
      204,
    );
    expect((await call('GET', '/api/v1/me', second)).statusCode).toBe(401);
    // Ending every other session.
    const third = cookieOf(
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'sa@example.com', password: 'a long enough password' },
      }),
    )!.value;
    expect((await call('DELETE', '/api/v1/auth/sessions', a.cookie)).json()).toEqual({
      revoked: 1,
    });
    expect((await call('GET', '/api/v1/me', third)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/me', a.cookie)).statusCode).toBe(200);
  });

  it('sign-in rotates the session the browser had', async () => {
    await cloudContext();
    const a = await signedUp('rot@example.com');
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      cookies: { wl_session: a.cookie },
      payload: { email: 'rot@example.com', password: 'a long enough password' },
    });
    expect(res.statusCode).toBe(200);
    expect((await call('GET', '/api/v1/me', a.cookie)).statusCode).toBe(401);
  });

  it('switches between orgs the user belongs to; another org is 404', async () => {
    await cloudContext();
    const a = await signedUp('multi@example.com');
    const b = await signedUp('someone@example.com');
    const orgOf = async (cookie: string) =>
      (await call('GET', '/api/v1/me', cookie)).json().user.org;
    const home = await orgOf(a.cookie);
    const other = await orgOf(b.cookie);
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: other.id, user_id: a.user.id, role: 'viewer' })
      .execute();
    const orgs = (await call('GET', '/api/v1/orgs', a.cookie)).json().orgs;
    expect(orgs.map((o: { id: string; current: boolean }) => [o.id, o.current])).toEqual([
      [home.id, true],
      [other.id, false],
    ]);
    const sw = await call('POST', `/api/v1/orgs/${other.id}/switch`, a.cookie);
    expect(sw.statusCode, sw.body).toBe(200);
    expect((await call('GET', '/api/v1/me', a.cookie)).json().user).toMatchObject({
      role: 'viewer',
      org: { id: other.id },
    });
    // Removed from it: back to the first membership.
    await ctx.db
      .deleteFrom('memberships')
      .where('user_id', '=', a.user.id)
      .where('org_id', '=', other.id)
      .execute();
    expect((await orgOf(a.cookie)).id).toBe(home.id);
    const stranger = await call('POST', `/api/v1/orgs/${other.id}/switch`, a.cookie);
    expect(stranger.statusCode).toBe(404);
  });

  it('an existing account joins an org from an invite with one click; Free can’t invite', async () => {
    await cloudContext();
    const owner = await signedUp('boss@team.example');
    const ownerOrg = (await call('GET', '/api/v1/me', owner.cookie)).json().user.org;
    // Cloud Free has one user.
    const free = await call('POST', '/api/v1/users/invites', owner.cookie, {
      email: 'mate@example.com',
      role: 'viewer',
    });
    expect(free.statusCode).toBe(409);
    expect(free.json().code).toBe('plan-limit');
    await ctx.app.entitlements!.put(ownerOrg.id, { plan: 'pro', source: 'beta' });
    const inv = await call('POST', '/api/v1/users/invites', owner.cookie, {
      email: 'mate@example.com',
      role: 'admin',
    });
    expect(inv.statusCode, inv.body).toBe(201);
    const token = (inv.json().link as string).split('/').pop()!;
    const mate = await signedUp('mate@example.com');
    const wrong = await signedUp('wrong@example.com');
    expect((await call('POST', `/api/v1/invites/${token}/join`, wrong.cookie)).json().code).toBe(
      'invite-other-email',
    );
    const join = await call('POST', `/api/v1/invites/${token}/join`, mate.cookie);
    expect(join.statusCode, join.body).toBe(200);
    expect(join.json().org).toMatchObject({ id: ownerOrg.id, role: 'admin', current: true });
    expect((await call('GET', '/api/v1/me', mate.cookie)).json().user.org.id).toBe(ownerOrg.id);
    expect((await call('GET', '/api/v1/orgs', mate.cookie)).json().orgs).toHaveLength(2);
    expect((await call('POST', `/api/v1/invites/${token}/join`, mate.cookie)).statusCode).toBe(410);
  });
});

describe('removing a user in Cloud', () => {
  it('ends the membership in this org only; the account goes with its last org', async () => {
    await cloudContext();
    const a = await signedUp('member@example.com');
    const b = await signedUp('admin@example.com');
    const bOrg = (await call('GET', '/api/v1/me', b.cookie)).json().user.org.id as string;
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: bOrg, user_id: a.user.id, role: 'viewer' })
      .execute();
    await call('POST', `/api/v1/orgs/${bOrg}/switch`, a.cookie);
    const removed = await call('DELETE', `/api/v1/users/${a.user.id}`, b.cookie);
    expect(removed.statusCode, removed.body).toBe(204);
    // Still an account, still Owner of its own org; the session in B's org ended.
    expect((await call('GET', '/api/v1/me', a.cookie)).statusCode).toBe(401);
    const back = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'member@example.com', password: 'a long enough password' },
    });
    expect(back.statusCode).toBe(200);
    expect(back.json().user.role).toBe('owner');
    expect(back.json().user.org.id).not.toBe(bOrg);
  });
});

// ------------------------------------------------------------------------------- OAuth

describe('GitHub and Google sign-in', () => {
  async function start(provider: string, cookie?: string, query: Record<string, string> = {}) {
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/auth/oauth/${provider}/start`,
      query,
      ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    });
    expect(res.statusCode, res.body).toBe(302);
    return { res, url: new URL(res.headers.location as string), state: cookieOf(res, 'wl_oauth')! };
  }

  async function callback(
    provider: string,
    code: string,
    opts: { cookie?: string; next?: string } = {},
  ) {
    const s = await start(provider, opts.cookie, {
      ...(opts.cookie ? { intent: 'link' } : {}),
      ...(opts.next ? { next: opts.next } : {}),
    });
    return ctx.app.inject({
      method: 'GET',
      url: `/api/v1/auth/oauth/${provider}/callback`,
      query: { code, state: s.url.searchParams.get('state')! },
      cookies: { wl_oauth: s.state.value, ...(opts.cookie ? { wl_session: opts.cookie } : {}) },
    });
  }

  it('starts with PKCE and a state bound to a short-lived HttpOnly cookie', async () => {
    await cloudContext(OAUTH);
    const { url, state } = await start('github', undefined, { next: '/clusters' });
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('redirect_uri')).toMatch(
      /\/api\/v1\/auth\/oauth\/github\/callback$/,
    );
    expect(state).toMatchObject({ httpOnly: true, secure: true, path: '/api/v1/auth/oauth' });
    expect(state.maxAge).toBe(600);
    // The cookie is sealed: it doesn't show the state or the verifier.
    expect(state.value).not.toContain(url.searchParams.get('state')!);
  });

  it('signs up with GitHub, then signs in to the same account by its id', async () => {
    await cloudContext(OAUTH);
    const res = await callback('github', 'gh-alice');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
    const cookie = cookieOf(res)!.value;
    const me = (await call('GET', '/api/v1/me', cookie)).json().user;
    expect(me).toMatchObject({ email: 'alice@example.com', role: 'owner', org: { plan: 'free' } });
    expect((await call('GET', '/api/v1/auth/account', cookie)).json()).toMatchObject({
      emailVerified: true,
      password: false,
      identities: [{ provider: 'github', email: 'alice@example.com' }],
    });
    // The token exchange carried the PKCE verifier.
    const exchange = mock.calls.find((c) => c.url.includes('access_token'))!;
    expect(new URLSearchParams(exchange.body).get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const again = await callback('github', 'gh-alice');
    expect((await call('GET', '/api/v1/me', cookieOf(again)!.value)).json().user.id).toBe(me.id);
    // Unlinking the only way in is refused.
    expect((await call('DELETE', '/api/v1/auth/identities/github', cookie)).json().code).toBe(
      'last-sign-in-method',
    );
  });

  it('scenario 5: an address with an account gets no second one from GitHub or Google; the account links them', async () => {
    await cloudContext(OAUTH);
    const pw = await signedUp('alice@example.com');
    const accounts = async (email: string) =>
      (
        await ctx.db
          .selectFrom('users')
          .select('id')
          .where(sql<string>`lower(email)`, '=', email)
          .execute()
      ).length;
    // GitHub, then Google with the address in other letters: refused, no session, no account.
    for (const [p, who] of [
      ['github', 'gh-alice'],
      ['google', 'g-alice'],
    ] as const) {
      const res = await callback(p, who);
      expect(res.headers.location).toBe('/signin?error=account-exists');
      expect(cookieOf(res)).toBeUndefined();
    }
    expect(await accounts('alice@example.com')).toBe(1);
    // A GitHub account first, then Google with its address: refused too (the owner's case).
    const gh = await callback('github', 'gh-bob');
    const bob = (await call('GET', '/api/v1/me', cookieOf(gh)!.value)).json().user;
    expect((await callback('google', 'g-bob')).headers.location).toBe(
      '/signin?error=account-exists',
    );
    expect(await accounts('bob@example.com')).toBe(1);
    // The password account links GitHub and Google after signing in; both then open it.
    for (const [p, who] of [
      ['github', 'gh-alice'],
      ['google', 'g-alice'],
    ] as const) {
      const linked = await callback(p, who, { cookie: pw.cookie });
      expect(linked.headers.location).toBe(`/settings/security?linked=${p}`);
      const via = await callback(p, who);
      expect((await call('GET', '/api/v1/me', cookieOf(via)!.value)).json().user.id).toBe(
        pw.user.id,
      );
    }
    // A provider account already linked elsewhere can't be linked again.
    const taken = await callback('github', 'gh-alice', { cookie: cookieOf(gh)!.value });
    expect(taken.headers.location).toBe('/settings/security?error=identity-taken');
    expect(bob.id).not.toBe(pw.user.id);
  });

  it("refuses GitHub's unverified primary address, Google's unverified one, and a wrong state", async () => {
    await cloudContext(OAUTH);
    expect((await callback('github', 'gh-unverified')).headers.location).toBe(
      '/signin?error=oauth-email-unverified',
    );
    expect((await callback('google', 'g-unverified')).headers.location).toBe(
      '/signin?error=oauth-email-unverified',
    );
    const s = await start('github');
    const forged = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/oauth/github/callback',
      query: { code: 'gh-alice', state: 'not-the-state' },
      cookies: { wl_oauth: s.state.value },
    });
    expect(forged.headers.location).toBe('/signin?error=oauth-state');
    const noCookie = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/auth/oauth/github/callback',
      query: { code: 'gh-alice', state: s.url.searchParams.get('state')! },
    });
    expect(noCookie.headers.location).toBe('/signin?error=oauth-state');
    expect(
      await ctx.db
        .selectFrom('users')
        .select('id')
        .where('email', '=', 'alice@example.com')
        .execute(),
    ).toEqual([]);
  });

  it('signs up with Google, and asks for the TOTP code after the OAuth step', async () => {
    await cloudContext(OAUTH);
    const res = await callback('google', 'g-carol');
    const cookie = cookieOf(res)!.value;
    const setup = (await call('POST', '/api/v1/auth/2fa/setup', cookie)).json();
    const on = await call('POST', '/api/v1/auth/2fa/enable', cookie, {
      code: totpCode(setup.secret),
    });
    expect(on.statusCode).toBe(200);
    const again = await callback('google', 'g-carol');
    expect(again.headers.location).toBe('/signin/2fa');
    expect(cookieOf(again)).toBeUndefined();
    expect(cookieOf(again, 'wl_mfa')).toBeDefined();
    // Where the sign-in was going goes along: to the code's page, and back to sign-in when the
    // provider says no (ADR-363).
    const next = '/welcome/pro?servers=4&term=monthly';
    const asked = await callback('google', 'g-carol', { next });
    expect(asked.headers.location).toBe(`/signin/2fa?redirect=${encodeURIComponent(next)}`);
  });

  it('the password reset form never reaches accounts made with GitHub', async () => {
    await cloudContext(OAUTH);
    await callback('github', 'gh-alice');
    const res = await call('POST', '/api/v1/auth/forgot-password', undefined, {
      email: 'alice@example.com',
    });
    // No SMTP in tests: 409 either way, before any lookup.
    expect([202, 409]).toContain(res.statusCode);
    const resets = await sql<{ n: string }>`SELECT count(*) AS n FROM password_resets`.execute(
      ctx.db,
    );
    expect(resets.rows[0]!.n).toBe('0');
  });
});

describe('the leaked-password range for the sign-up page (0.9.9)', () => {
  it('answers the range for 5 hash characters: the page finds the rest itself', async () => {
    await cloudContext();
    const h = sha1(BREACHED);
    const res = await call('GET', `/api/v1/auth/password-range/${h.slice(0, 5).toLowerCase()}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const lines = (res.json().range as string).split(/\r?\n/);
    expect(lines).toContain(`${h.slice(5)}:42`);
    // Only the prefix left this server, once: the second ask is answered from memory.
    const asked = () => mock.calls.filter((c) => c.url.includes('pwnedpasswords'));
    expect(asked().map((c) => c.url)).toEqual([
      `https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`,
    ]);
    await call('GET', `/api/v1/auth/password-range/${h.slice(0, 5)}`);
    expect(asked()).toHaveLength(1);
    // A password nobody leaked: its range does not have its ending.
    const other = sha1('something nobody uses 7781');
    const clean = await call('GET', `/api/v1/auth/password-range/${other.slice(0, 5)}`);
    expect(clean.json().range).not.toContain(other.slice(5));
  });

  it('takes 5 hex characters and nothing else; says so when the list cannot be reached', async () => {
    await cloudContext();
    for (const bad of ['abcd', 'abcdef', 'zzzzz', sha1(BREACHED)]) {
      expect((await call('GET', `/api/v1/auth/password-range/${bad}`)).statusCode, bad).toBe(400);
    }
    mock.hibpDown = true;
    const down = await call('GET', '/api/v1/auth/password-range/ABCDE');
    expect(down.statusCode).toBe(503);
    expect(down.json().code).toBe('breach-check-unavailable');
    // And nothing is remembered from a failure.
    mock.hibpDown = false;
    expect((await call('GET', '/api/v1/auth/password-range/ABCDE')).statusCode).toBe(200);
  });

  it('allows 60 lookups a minute per visitor address', async () => {
    await cloudContext();
    const range = (remoteAddress: string) =>
      ctx.app.inject({ method: 'GET', url: '/api/v1/auth/password-range/ABCDE', remoteAddress });
    for (let i = 0; i < 60; i++) expect((await range('10.9.0.1')).statusCode).toBe(200);
    const over = await range('10.9.0.1');
    expect(over.statusCode).toBe(429);
    // Another address has its own 60.
    expect((await range('10.9.0.2')).statusCode).toBe(200);
  });

  it('logs nothing about a lookup: no request line, no prefix, not when the list is down', async () => {
    const lines: string[] = [];
    mock = mockServices();
    ctx = await createTestContext(
      {
        ...CLOUD,
        logLevel: 'info',
        accounts: {
          turnstile: {},
          supportEmail: 'support@watchlog.io',
          sampleUrl: 'https://demo.watchlog.io',
        },
      },
      { fetch: mock.fetch, logStream: { write: (line: string) => void lines.push(line) } },
    );
    const h = sha1(BREACHED);
    expect((await call('GET', `/api/v1/auth/password-range/${h.slice(0, 5)}`)).statusCode).toBe(
      200,
    );
    expect((await call('GET', '/api/v1/auth/password-range/zzzzz')).statusCode).toBe(400);
    mock.hibpDown = true;
    expect((await call('GET', '/api/v1/auth/password-range/ABCDE')).statusCode).toBe(503);
    expect(lines.filter((l) => /password-range|breached-password/.test(l))).toEqual([]);
    expect(lines.filter((l) => l.includes(h.slice(0, 5)) || l.includes('ABCDE'))).toEqual([]);
    // Logging is on: another route's request is in the log.
    await call('GET', '/api/v1/auth/config');
    expect(lines.some((l) => l.includes('/api/v1/auth/config'))).toBe(true);
    // And a URL quoted anywhere else has the prefix masked.
    expect(urlWithoutSecrets('/api/v1/auth/password-range/5BAA6?x=1')).not.toContain('5BAA6');
  });

  it('is not there in Community: no call leaves a self-hosted server', async () => {
    mock = mockServices();
    ctx = await createTestContext({}, { fetch: mock.fetch });
    expect((await call('GET', '/api/v1/auth/password-range/ABCDE')).statusCode).toBe(404);
    expect(mock.calls).toEqual([]);
  });

  it('sign-up checks the password before Turnstile, so a leaked one does not spend the token', async () => {
    await cloudContext({ turnstile: { secretKey: 'sec', siteKey: 'site' } });
    const cloudflare = () => mock.calls.filter((c) => c.url.includes('challenges.cloudflare'));
    const bad = await signup('order@example.com', { password: BREACHED, turnstileToken: 'good' });
    expect(bad.json().code).toBe('password-breached');
    expect(bad.json().detail).toBe(
      'This password is in a list of leaked passwords. Pick a different one.',
    );
    expect(cloudflare()).toHaveLength(0);
    // The same token, another password: it goes through.
    const ok = await signup('order@example.com', { turnstileToken: 'good' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(cloudflare()).toHaveLength(1);
  });
});

describe('Turnstile on sign-in (ADR-175, amended in 0.9.9)', () => {
  const PASSWORD = 'a long enough password';
  async function account(email: string) {
    const id = newId();
    const orgId = newId();
    await ctx.db
      .insertInto('orgs')
      .values({ id: orgId, name: 'x', slug: `x-${id.slice(-10)}`, plan: 'free' })
      .execute();
    await ctx.db
      .insertInto('users')
      .values({ id, email, name: 'U', password_hash: await hashPassword(PASSWORD) })
      .execute();
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: orgId, user_id: id, role: 'owner' })
      .execute();
  }
  const login = (
    email: string,
    extra: object = {},
    remoteAddress = nextIp(),
    password = PASSWORD,
  ) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      payload: { email, password, ...extra },
    });
  const cloudflare = () => mock.calls.filter((c) => c.url.includes('challenges.cloudflare'));

  it('pass: a token Cloudflare accepts signs in, and every password sign-in is checked', async () => {
    await cloudContext({
      turnstile: { secretKey: TURNSTILE_TEST.pass, siteKey: TURNSTILE_TEST.siteKey },
    });
    await account('pass@example.com');
    const res = await login(
      'pass@example.com',
      { turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
      '10.7.0.1',
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(cookieOf(res)).toBeDefined();
    const sent = new URLSearchParams(cloudflare()[0]!.body);
    expect(sent.get('response')).toBe('XXXX.DUMMY.TOKEN.XXXX');
    expect(sent.get('remoteip')).toBe('10.7.0.1');
    // A wrong password is checked by Turnstile too, and answers as ever.
    const wrong = await login(
      'pass@example.com',
      { turnstileToken: 't' },
      nextIp(),
      'not the password',
    );
    expect(wrong.statusCode).toBe(401);
    expect(cloudflare()).toHaveLength(2);
    // With a token, the strict windows are not counted: 12 more sign-ins from 12 addresses.
    for (let i = 0; i < 12; i++) {
      expect((await login('pass@example.com', { turnstileToken: 't' })).statusCode).toBe(200);
    }
  });

  it('fail: a token Cloudflare refuses does not sign in, right password or not', async () => {
    await cloudContext({
      turnstile: { secretKey: TURNSTILE_TEST.fail, siteKey: TURNSTILE_TEST.siteKey },
    });
    await account('fail@example.com');
    const res = await login('fail@example.com', { turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('turnstile-failed');
    expect(cookieOf(res)).toBeUndefined();
    // A token that was already used (a form submitted twice) is refused the same way.
    await closeTestContext(ctx);
    await cloudContext({
      turnstile: { secretKey: TURNSTILE_TEST.spent, siteKey: TURNSTILE_TEST.siteKey },
    });
    await account('fail@example.com');
    expect((await login('fail@example.com', { turnstileToken: 'spent' })).json().code).toBe(
      'turnstile-failed',
    );
  });

  it('missing token: sign-in still works, 5 times per account in 15 minutes', async () => {
    await cloudContext({
      turnstile: { secretKey: TURNSTILE_TEST.pass, siteKey: TURNSTILE_TEST.siteKey },
    });
    await account('blocked@example.com');
    await account('other@example.com');
    // Each from another address: the limit is the account's.
    for (let i = 0; i < 5; i++) {
      const res = await login('blocked@example.com');
      expect(res.statusCode, `attempt ${i + 1}: ${res.body}`).toBe(200);
    }
    expect(cloudflare()).toHaveLength(0);
    const sixth = await login('blocked@example.com');
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toMatchObject({
      code: 'rate-limited',
      detail: 'Too many sign-in attempts without the human check. Try again in 15 minutes.',
    });
    expect(cookieOf(sixth)).toBeUndefined();
    // Wrong passwords count the same: a bot that skips the widget gets five guesses.
    for (let i = 0; i < 5; i++) {
      expect((await login('other@example.com', {}, nextIp(), 'a wrong guess')).statusCode).toBe(
        401,
      );
    }
    expect((await login('other@example.com')).statusCode).toBe(429);
    // The human check opens the door again: the strict window is only for sign-ins without it.
    expect((await login('blocked@example.com', { turnstileToken: 't' })).statusCode).toBe(200);
  });

  it('missing token: 10 sign-ins per visitor address in 15 minutes, whatever the account', async () => {
    await cloudContext({
      turnstile: { secretKey: TURNSTILE_TEST.pass, siteKey: TURNSTILE_TEST.siteKey },
    });
    for (let i = 0; i < 10; i++) {
      // Unknown accounts: the answer is the usual 401.
      expect((await login(`nobody${i}@example.com`, {}, '10.8.8.8')).statusCode).toBe(401);
    }
    const next = await login('nobody10@example.com', {}, '10.8.8.8');
    expect(next.statusCode).toBe(429);
    expect(next.json().code).toBe('rate-limited');
    expect((await login('nobody11@example.com', {}, '10.8.8.9')).statusCode).toBe(401);
  });

  it('the fallback: when Cloudflare cannot be asked, sign-in works behind the same strict limits', async () => {
    await cloudContext({ turnstile: { secretKey: 'sec', siteKey: 'site' } });
    await account('outage@example.com');
    for (let i = 0; i < 5; i++) {
      // 'boom': the mock's Cloudflare does not answer.
      expect((await login('outage@example.com', { turnstileToken: 'boom' })).statusCode).toBe(200);
    }
    expect((await login('outage@example.com', { turnstileToken: 'boom' })).statusCode).toBe(429);
    // Cloudflare is back: a good token signs in, a refused one does not.
    expect((await login('outage@example.com', { turnstileToken: 'good' })).statusCode).toBe(200);
    expect((await login('outage@example.com', { turnstileToken: 'bad' })).statusCode).toBe(400);
  });

  it('without a Turnstile secret nothing is asked and nothing is limited more', async () => {
    await cloudContext();
    await account('plain@example.com');
    for (let i = 0; i < 8; i++) {
      expect((await login('plain@example.com')).statusCode).toBe(200);
    }
    expect(cloudflare()).toHaveLength(0);
  });

  it('Community has no Turnstile: a token in the body is ignored', async () => {
    mock = mockServices();
    ctx = await createTestContext({}, { fetch: mock.fetch });
    await account('self@example.com');
    for (let i = 0; i < 8; i++) {
      const res = await login('self@example.com', i % 2 ? { turnstileToken: 'anything' } : {});
      expect(res.statusCode, res.body).toBe(200);
    }
    expect(mock.calls).toEqual([]);
  });
});

describe('"Forgot your password?" with Turnstile (ADR-175, amended in 0.9.10)', () => {
  const PASSWORD = 'a long enough password';
  const run = Date.now();
  const known = `reset-${run}@example.com`;
  const unknown = `nobody-${run}@example.com`;
  async function account(email: string) {
    const id = newId();
    const orgId = newId();
    await ctx.db
      .insertInto('orgs')
      .values({ id: orgId, name: 'x', slug: `x-${id.slice(-10)}`, plan: 'free' })
      .execute();
    await ctx.db
      .insertInto('users')
      .values({ id, email, name: 'U', password_hash: await hashPassword(PASSWORD) })
      .execute();
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: orgId, user_id: id, role: 'owner' })
      .execute();
  }
  async function withMail(secretKey: string, smtpUrl = TEST_SMTP_URL) {
    mock = mockServices();
    ctx = await createTestContext(
      {
        ...CLOUD,
        smtp: { url: smtpUrl, from: 'WatchLog <hello@watchlog.test>' },
        accounts: {
          turnstile: { secretKey, siteKey: TURNSTILE_TEST.siteKey },
          supportEmail: 'support@watchlog.io',
          sampleUrl: 'https://demo.watchlog.io',
        },
      },
      { fetch: mock.fetch },
    );
    await account(known);
  }
  const forgot = (email: string, extra: object = {}, remoteAddress = nextIp()) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      remoteAddress,
      payload: { email, ...extra },
    });
  const answer = (r: LightMyRequestResponse) => `${r.statusCode} ${r.body}`;
  const links = async () =>
    (await ctx.db.selectFrom('password_resets').select('id').execute()).length;

  it('no token: 5 requests per address typed in 15 minutes, the same answer with an account or without', async () => {
    await withMail(TURNSTILE_TEST.pass);
    for (let i = 0; i < 5; i++) {
      const a = await forgot(known);
      const b = await forgot(unknown);
      expect(a.statusCode, a.body).toBe(202);
      expect(answer(a)).toBe(answer(b));
    }
    const a = await forgot(known);
    const b = await forgot(unknown);
    expect(a.statusCode).toBe(429);
    expect(a.json()).toMatchObject({
      code: 'rate-limited',
      detail: 'Too many requests without the human check. Try again in 15 minutes.',
    });
    expect(answer(a)).toBe(answer(b));
    // The account got its links, 3 an hour as before; the unknown address got nothing.
    await vi.waitFor(async () => expect(await links()).toBe(3));
    await vi.waitFor(async () => expect(await mailpitMessages(known)).toHaveLength(3));
    expect(await mailpitMessages(unknown)).toEqual([]);
    // Cloudflare was never asked: there was no token to ask about.
    expect(mock.calls.filter((c) => c.url.includes('challenges.cloudflare'))).toEqual([]);
    // With the human check the strict window does not apply.
    expect((await forgot(known, { turnstileToken: 't' })).statusCode).toBe(202);
  });

  it('no token: 10 requests per visitor address in 15 minutes, whatever the address typed', async () => {
    await withMail(TURNSTILE_TEST.pass);
    // The route also allows 5 a minute per visitor, so 10 in a burst can't be sent here:
    // the window is filled as 10 requests over a few minutes would fill it.
    for (let i = 0; i < 10; i++) ctx.app.accounts!.unverifiedResetsPerIp.hit('10.6.6.6');
    const over = await forgot(known, {}, '10.6.6.6');
    expect(over.statusCode).toBe(429);
    expect(over.json().code).toBe('rate-limited');
    expect(answer(over)).toBe(answer(await forgot(unknown, {}, '10.6.6.6')));
    expect((await forgot(known, {}, '10.6.6.7')).statusCode).toBe(202);
    // With the human check the address is not held back.
    expect((await forgot(known, { turnstileToken: 't' }, '10.6.6.6')).statusCode).toBe(202);
  });

  it('Cloudflare unreachable: the same fallback; a refused token is refused, with no link', async () => {
    await withMail('sec');
    for (let i = 0; i < 5; i++) {
      expect((await forgot(known, { turnstileToken: 'boom' })).statusCode).toBe(202);
    }
    expect((await forgot(known, { turnstileToken: 'boom' })).statusCode).toBe(429);
    await vi.waitFor(async () => expect(await links()).toBe(3));
    const refused = await forgot(unknown, { turnstileToken: 'bad' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('turnstile-failed');
    expect((await forgot(known, { turnstileToken: 'bad' })).json().code).toBe('turnstile-failed');
    expect(await links()).toBe(3);
  });

  it('answers before the email is sent, so its timing says nothing about the account', async () => {
    // An email server that accepts the connection and never answers.
    const sockets = new Set<Socket>();
    const silent: Server = createServer((s) => void sockets.add(s));
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    const port = (silent.address() as { port: number }).port;
    try {
      await withMail(TURNSTILE_TEST.pass, `smtp://127.0.0.1:${port}`);
      const started = Date.now();
      const res = await forgot(known, { turnstileToken: 't' });
      expect(res.statusCode).toBe(202);
      expect(Date.now() - started).toBeLessThan(1500);
      await vi.waitFor(async () => expect(await links()).toBe(1));
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => silent.close(() => r()));
    }
  });
});

describe('a hashed password row stays usable', () => {
  it('argon2id hashes verify through login in Cloud', async () => {
    await cloudContext();
    const id = newId();
    const orgId = newId();
    await ctx.db
      .insertInto('orgs')
      .values({ id: orgId, name: 'x', slug: `x-${id.slice(0, 6)}`, plan: 'free' })
      .execute();
    await ctx.db
      .insertInto('users')
      .values({
        id,
        email: 'old@example.com',
        name: 'Old',
        password_hash: await hashPassword('old password 123'),
      })
      .execute();
    await ctx.db
      .insertInto('memberships')
      .values({ id: newId(), org_id: orgId, user_id: id, role: 'owner' })
      .execute();
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'old@example.com', password: 'old password 123' },
    });
    expect(res.statusCode).toBe(200);
    expect(cookieOf(res)!.secure).toBe(true);
  });
});

// ------------------------------------------------------------------- invite waves (ADR-173)

describe('invite waves: signup needs an invite until staff open it to everyone', () => {
  afterEach(async () => {
    // The test database starts public (global-setup.ts); leave it so.
    if (ctx) await setSignupMode(ctx.db, 'public', 'tests');
  });

  async function inviteMode() {
    await cloudContext(OAUTH);
    await setSignupMode(ctx.db, 'invite', 'staff@watchlog.io');
  }
  const issue = (email: string, now?: Date) =>
    issueSignupInvite(ctx.db, { email, staffEmail: 'staff@watchlog.io', now });
  const check = (invite: string) =>
    call('POST', '/api/v1/auth/signup-invite', undefined, { invite });

  it('refuses signup without an invite, takes one for its address once, and says so in the config', async () => {
    await inviteMode();
    expect((await call('GET', '/api/v1/auth/config')).json().signupMode).toBe('invite');
    const none = await signup('wave@example.com');
    expect(none.statusCode).toBe(403);
    expect(none.json().code).toBe('invite-required');
    const forged = await signup('wave@example.com', { invite: 'wl_si_not-a-real-code' });
    expect(forged.json().code).toBe('invite-required');

    const { code, invite } = await issue('Wave@Example.com');
    expect(invite.email).toBe('wave@example.com');
    expect(Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)).toBe(14 * 86_400_000);
    // Only the hash is stored.
    const row = await ctx.db
      .selectFrom('signup_invites')
      .selectAll()
      .where('id', '=', invite.id)
      .executeTakeFirstOrThrow();
    expect(row.code_hash).not.toContain(code.slice(6));
    expect((await check(code)).json()).toMatchObject({ email: 'wave@example.com' });

    const other = await signup('someone-else@example.com', { invite: code });
    expect(other.statusCode).toBe(403);
    expect(other.json().code).toBe('invite-email-mismatch');

    const ok = await signup('wave@example.com', { invite: code });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(cookieOf(ok)).toBeDefined();
    const [listed] = await listSignupInvites(ctx.db, { email: 'wave@example.com' });
    expect(listed!.status).toBe('used');

    // Single use.
    expect((await check(code)).statusCode).toBe(404);
    expect((await check(code)).json().code).toBe('invite-invalid');
    expect((await signup('wave@example.com', { invite: code })).json().code).toBe(
      'invite-required',
    );
  });

  it('a newer invite replaces the older one, and an invite stops after 14 days', async () => {
    await inviteMode();
    const first = await issue('again@example.com');
    const second = await issue('again@example.com');
    expect((await check(first.code)).statusCode).toBe(404);
    expect((await check(second.code)).statusCode).toBe(200);
    const statuses = (await listSignupInvites(ctx.db, { email: 'again@example.com' })).map(
      (i) => i.status,
    );
    expect(statuses).toEqual(['pending', 'revoked']);

    const old = await issue('late@example.com', new Date(Date.now() - 15 * 86_400_000));
    expect((await check(old.code)).statusCode).toBe(404);
    expect((await signup('late@example.com', { invite: old.code })).statusCode).toBe(403);
  });

  it('GitHub signup needs the invite the page started with; existing accounts still sign in', async () => {
    await inviteMode();
    const startWith = async (query: Record<string, string>) => {
      const res = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/oauth/github/start',
        query,
      });
      expect(res.statusCode, res.body).toBe(302);
      const url = new URL(res.headers.location as string);
      return ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/oauth/github/callback',
        query: { code: 'gh-alice', state: url.searchParams.get('state')! },
        cookies: { wl_oauth: cookieOf(res, 'wl_oauth')!.value },
      });
    };
    const refused = await startWith({});
    expect(refused.headers.location).toBe('/signin?error=invite-required');
    expect(
      await ctx.db
        .selectFrom('users')
        .select('id')
        .where('email', '=', 'alice@example.com')
        .execute(),
    ).toEqual([]);

    // The code reached the invited mailbox; GitHub's address may differ from it.
    const { code } = await issue('alice.work@example.com');
    const ok = await startWith({ invite: code });
    expect(ok.headers.location).toBe('/');
    expect(cookieOf(ok)).toBeDefined();
    expect((await listSignupInvites(ctx.db, { email: 'alice.work@example.com' }))[0]!.status).toBe(
      'used',
    );
    // Signing in again with the linked GitHub account needs no invite.
    const again = await startWith({});
    expect(again.headers.location).toBe('/');
  });

  it('in public mode anyone signs up, as before', async () => {
    await cloudContext();
    expect((await call('GET', '/api/v1/auth/config')).json().signupMode).toBe('public');
    expect((await signup('open@example.com')).statusCode).toBe(201);
  });
});
