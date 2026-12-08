// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { DEV_SECRET_KEY, loadConfig } from '../src/config.js';

const KEY = Buffer.alloc(32, 1).toString('base64');

describe('loadConfig', () => {
  it('treats empty variables as unset (Compose passes VAR= when unset)', () => {
    const c = loadConfig({
      DATABASE_URL: 'postgres://u:p@db:5432/watchlog',
      WATCHLOG_SECRET_KEY: KEY,
      WATCHLOG_PUBLIC_URL: '',
      WATCHLOG_INGEST_URL: '',
      VICTORIAMETRICS_URL: '',
      WATCHLOG_ADMIN_EMAIL: '',
      WATCHLOG_SMTP_URL: '',
      PORT: '',
    });
    expect(c.publicUrl).toBeUndefined();
    expect(c.victoriaMetricsUrl).toBeUndefined();
    expect(c.adminEmail).toBeUndefined();
    expect(c.smtp).toBeUndefined();
    expect(c.port).toBe(4080);
    expect(c.telegramApiUrl).toBe('https://api.telegram.org');
  });

  it('reads an empty or blank WATCHLOG_EGRESS_LEARNING_DAYS as the default of 7, not 0 (ADR-187)', () => {
    const base = { DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: KEY };
    expect(loadConfig(base).egressLearningDays).toBe(7);
    for (const blank of ['', ' ', '\t', '  \n'])
      expect(loadConfig({ ...base, WATCHLOG_EGRESS_LEARNING_DAYS: blank }).egressLearningDays).toBe(
        7,
      );
    expect(loadConfig({ ...base, WATCHLOG_EGRESS_LEARNING_DAYS: '0' }).egressLearningDays).toBe(0);
    expect(loadConfig({ ...base, WATCHLOG_EGRESS_LEARNING_DAYS: ' 3 ' }).egressLearningDays).toBe(
      3,
    );
    expect(() => loadConfig({ ...base, WATCHLOG_EGRESS_LEARNING_DAYS: 'seven' })).toThrow(
      /WATCHLOG_EGRESS_LEARNING_DAYS/,
    );
  });

  it("reads the demo cache's settings within their bounds, defaults when unset (ADR-206)", () => {
    const base = { DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: KEY };
    expect(loadConfig(base).demoCache).toEqual({ seconds: 15, maxMb: 64, maxUpstream: 16 });
    expect(
      loadConfig({
        ...base,
        WATCHLOG_DEMO_CACHE_SECONDS: '30',
        WATCHLOG_DEMO_CACHE_MB: ' 128 ',
        WATCHLOG_DEMO_MAX_UPSTREAM: '',
      }).demoCache,
    ).toEqual({ seconds: 30, maxMb: 128, maxUpstream: 16 });
    for (const [name, bad] of [
      ['WATCHLOG_DEMO_CACHE_SECONDS', '4'],
      ['WATCHLOG_DEMO_CACHE_SECONDS', '61'],
      ['WATCHLOG_DEMO_CACHE_MB', '1.5'],
      ['WATCHLOG_DEMO_MAX_UPSTREAM', '0'],
      ['WATCHLOG_DEMO_MAX_UPSTREAM', 'many'],
    ] as const) {
      expect(() => loadConfig({ ...base, [name]: bad })).toThrow(new RegExp(name));
    }
  });

  it('reads the country header and the fixed API token limits (ADR-125)', () => {
    const base = { DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: KEY };
    expect(loadConfig(base).mcpEnabled).toBe(true);
    expect(loadConfig({ ...base, WATCHLOG_MCP_ENABLED: 'false' }).mcpEnabled).toBe(false);
    expect(() => loadConfig({ ...base, WATCHLOG_MCP_ENABLED: 'no' })).toThrow(
      /WATCHLOG_MCP_ENABLED/,
    );
    expect(loadConfig(base).clientCountryHeader).toBeUndefined();
    expect(loadConfig({ ...base, WATCHLOG_CLIENT_COUNTRY_HEADER: 'CF-IPCountry' })).toMatchObject({
      clientCountryHeader: 'CF-IPCountry',
      apiTokenLimits: { restPerMinute: 300, mcpCallsPerMinute: 60 },
    });
    expect(() => loadConfig({ ...base, WATCHLOG_CLIENT_COUNTRY_HEADER: 'a b' })).toThrow(
      /WATCHLOG_CLIENT_COUNTRY_HEADER/,
    );
  });

  it("reads the MCP server's OAuth settings (ADR-274): on with MCP, off in the demo", () => {
    const base = { DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: KEY };
    expect(loadConfig(base)).toMatchObject({ mcpOAuthEnabled: true, mcpOAuthExemptRanges: [] });
    expect(loadConfig(base).openaiAppsChallenge).toBeUndefined();
    // Compose's empty values are unset.
    const blank = loadConfig({
      ...base,
      WATCHLOG_MCP_OAUTH_ENABLED: '',
      WATCHLOG_MCP_OAUTH_EXEMPT_RANGES: '',
      WATCHLOG_OPENAI_APPS_CHALLENGE: '',
    });
    expect(blank.mcpOAuthEnabled).toBe(true);
    expect(blank.openaiAppsChallenge).toBeUndefined();
    for (const off of [
      { WATCHLOG_MCP_OAUTH_ENABLED: 'false' },
      { WATCHLOG_MCP_ENABLED: 'false' },
      { WATCHLOG_DEMO_MODE: 'true' },
    ]) {
      expect(loadConfig({ ...base, ...off }).mcpOAuthEnabled, JSON.stringify(off)).toBe(false);
    }
    expect(
      loadConfig({ ...base, WATCHLOG_MCP_OAUTH_EXEMPT_RANGES: '192.0.2.0/24, 2001:db8::/32' })
        .mcpOAuthExemptRanges,
    ).toEqual(['192.0.2.0/24', '2001:db8::/32']);
    expect(
      loadConfig({ ...base, WATCHLOG_OPENAI_APPS_CHALLENGE: ' abc-123_XYZ ' }).openaiAppsChallenge,
    ).toBe('abc-123_XYZ');
    for (const [name, bad] of [
      ['WATCHLOG_MCP_OAUTH_ENABLED', 'yes'],
      ['WATCHLOG_MCP_OAUTH_EXEMPT_RANGES', 'not-a-range'],
      ['WATCHLOG_OPENAI_APPS_CHALLENGE', 'has a space'],
    ] as const) {
      expect(() => loadConfig({ ...base, [name]: bad })).toThrow(new RegExp(name));
    }
  });

  it('rejects invalid URLs and ports', () => {
    const base = { DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: KEY };
    expect(() => loadConfig({ ...base, WATCHLOG_PUBLIC_URL: 'not a url' })).toThrow(
      /WATCHLOG_PUBLIC_URL/,
    );
    expect(() => loadConfig({ ...base, PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('refuses to start without a valid WATCHLOG_SECRET_KEY and never generates one (ADR-079)', () => {
    expect(() => loadConfig({ DATABASE_URL: 'x' })).toThrow(
      /WATCHLOG_SECRET_KEY is not set.*openssl rand -base64 32.*backup/,
    );
    for (const bad of ['short', Buffer.alloc(16).toString('base64'), 'z'.repeat(64)]) {
      expect(() => loadConfig({ DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: bad })).toThrow(
        /WATCHLOG_SECRET_KEY is malformed/,
      );
    }
    const hex = loadConfig({ DATABASE_URL: 'x', WATCHLOG_SECRET_KEY: 'ab'.repeat(32) });
    expect(hex.secretKey).toEqual(Buffer.alloc(32, 0xab));
    // Development mode uses the published dev key, the way it defaults DATABASE_URL.
    const dev = loadConfig({ NODE_ENV: 'development' });
    expect(dev.secretKey).toEqual(Buffer.from(DEV_SECRET_KEY, 'base64'));
  });
});
