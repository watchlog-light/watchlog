// SPDX-License-Identifier: AGPL-3.0-only
// Where PostgreSQL is (ADR-284): DATABASE_URL, or its parts on their own, so any password
// works. Passwords with / # ? % @ : + and spaces, set on their own and in a correctly encoded
// URL, read as written and log in to a real server; a URL that can't be read stops the start
// with one line that never holds the password; DATABASE_URL alone is what it always was.
import pg from 'pg';
import { parseIntoClientConfig } from 'pg-connection-string';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAppRoleName, loadConfig, loadOwnerDatabase, tryLoadDatabase } from '../src/config.js';
import { DatabaseConfigError, resolveDatabase, type DbConnection } from '../src/db/connection.js';
import { createDb, describeDbError } from '../src/db/index.js';
import { migrateUp } from '../src/db/migrate.js';
import { storedLicenseExists } from '../src/modules/license/service.js';

const KEY = Buffer.alloc(32, 1).toString('base64');
/** The bug report's password, and one per character that a URL gives a meaning. */
const PASSWORDS = [
  'Ab/c#d?e%25f@g:h+i',
  'slash/in/it',
  'hash#in#it',
  'question?mark',
  'per%cent%25and%zz',
  'at@sign@',
  'colon:and:more',
  'plus+plus',
  'with spaces in it',
  "quote's and \\backslash",
  '1234/starts-with-digits',
];
const parts = (password: string) => ({
  WATCHLOG_DB_HOST: 'postgres',
  WATCHLOG_DB_PORT: '5432',
  WATCHLOG_DB_USER: 'watchlog',
  WATCHLOG_DB_PASSWORD: password,
  WATCHLOG_DB_NAME: 'watchlog',
});
/** What pg reads from a connection: the URL's own reading, or the parts. */
const read = (conn: DbConnection) =>
  conn.connectionString !== undefined
    ? (parseIntoClientConfig(conn.connectionString) as DbConnection)
    : conn;

describe('the database setting (ADR-284)', () => {
  it('takes any password on its own in WATCHLOG_DB_PASSWORD, as written', () => {
    for (const password of PASSWORDS) {
      const c = loadConfig({ ...parts(password), WATCHLOG_SECRET_KEY: KEY });
      expect(c.database).toEqual({
        host: 'postgres',
        port: 5432,
        user: 'watchlog',
        password,
        database: 'watchlog',
      });
      // No URL anywhere for pg to read.
      expect(c.database.connectionString).toBeUndefined();
      expect(c.databaseSystem).toBe(c.database);
    }
  });

  it('takes any password in a correctly URL-encoded DATABASE_URL', () => {
    for (const password of PASSWORDS) {
      const url = `postgres://watchlog:${encodeURIComponent(password)}@postgres:5432/watchlog`;
      const c = loadConfig({ DATABASE_URL: url, WATCHLOG_SECRET_KEY: KEY });
      // DATABASE_URL alone is handed to pg as it always was.
      expect(c.database).toEqual({ connectionString: url });
      expect(read(c.database)).toMatchObject({
        host: 'postgres',
        port: 5432,
        user: 'watchlog',
        password,
        database: 'watchlog',
      });
    }
  });

  it('keeps DATABASE_URL alone exactly as before, for installs that never change (ADR-107)', () => {
    for (const url of [
      'postgres://watchlog:0a1b2c3d4e5f@postgres:5432/watchlog',
      'postgres://u:p@db.internal:6543/w?sslmode=require&application_name=x',
      'postgresql://watchlog@localhost/watchlog',
      // What the published image already accepted: an @ or : left in, or a % that isn't one.
      'postgres://watchlog:abc@def@postgres:5432/watchlog',
      'postgres://watchlog:abc:def@postgres:5432/watchlog',
      'postgres://watchlog:ab%zzcd@postgres:5432/watchlog',
      // pg's other forms aren't URLs and aren't checked.
      'socket:/var/run/postgresql?db=watchlog',
      '/var/run/postgresql watchlog',
    ]) {
      expect(loadConfig({ DATABASE_URL: url, WATCHLOG_SECRET_KEY: KEY }).database).toEqual({
        connectionString: url,
      });
    }
  });

  it('lets each part win over the same part of DATABASE_URL, keeping the rest and its TLS', () => {
    const url = 'postgres://app:old-pass@db.example.com:6543/shop?sslmode=require';
    expect(
      resolveDatabase({ DATABASE_URL: url, WATCHLOG_DB_PASSWORD: 'new/pass#?%25' }),
    ).toMatchObject({
      host: 'db.example.com',
      port: 6543,
      user: 'app',
      password: 'new/pass#?%25',
      database: 'shop',
      ssl: {},
    });
    // Every part set: only the URL's TLS is left of it.
    const all = resolveDatabase({ DATABASE_URL: url, ...parts('p@ss:w/rd') })!;
    expect(all).toMatchObject({
      host: 'postgres',
      port: 5432,
      user: 'watchlog',
      password: 'p@ss:w/rd',
      database: 'watchlog',
      ssl: {},
    });
    expect(all.connectionString).toBeUndefined();
    // Without a URL: the host is needed, the rest has defaults.
    expect(resolveDatabase({ WATCHLOG_DB_HOST: 'h', WATCHLOG_DB_PASSWORD: 'x/y' })).toEqual({
      host: 'h',
      port: 5432,
      user: 'watchlog',
      password: 'x/y',
      database: 'watchlog',
    });
    // Compose passes an unset variable as empty: empty parts are unset.
    const empty = { WATCHLOG_DB_HOST: '', WATCHLOG_DB_PASSWORD: '', WATCHLOG_DB_PORT: '' };
    expect(loadConfig({ DATABASE_URL: url, ...empty, WATCHLOG_SECRET_KEY: KEY }).database).toEqual({
      connectionString: url,
    });
  });

  it("stops the start with one line when DATABASE_URL can't be read, never with the password", () => {
    for (const password of ['Ab/c#d?e%25f@g:h+i', 'abc/def', 'abc#def', 'abc?def', '1234/x']) {
      const url = `postgres://watchlog:${password}@postgres:5432/watchlog`;
      for (const load of [
        () => loadConfig({ DATABASE_URL: url, WATCHLOG_SECRET_KEY: KEY }),
        () => loadOwnerDatabase({ DATABASE_URL: url }),
        // A part next to it doesn't make an unreadable URL readable.
        () => resolveDatabase({ DATABASE_URL: url, WATCHLOG_DB_USER: 'watchlog' }),
      ]) {
        let error: unknown;
        try {
          load();
        } catch (err) {
          error = err;
        }
        expect(error, password).toBeInstanceOf(DatabaseConfigError);
        const message = (error as Error).message;
        expect(message).toMatch(
          /^DATABASE_URL can't be read as a URL: .*URL-encoded.*WATCHLOG_DB_PASSWORD/,
        );
        expect(message).not.toContain('\n');
        expect(message).not.toContain(password);
        expect(message).not.toContain('postgres://');
      }
    }
    // The backend then says "cannot start: <this>"; the first look of the anomaly-worker and
    // the CLI's messages read it as no database.
    expect(
      tryLoadDatabase({ DATABASE_URL: 'postgres://watchlog:abc/def@postgres/watchlog' }),
    ).toBeNull();
  });

  it('asks for the database, or its host, and a real port', () => {
    expect(() => loadConfig({ WATCHLOG_SECRET_KEY: KEY })).toThrow(
      /DATABASE_URL is required, or the database's parts: WATCHLOG_DB_HOST/,
    );
    expect(() => loadConfig({ WATCHLOG_DB_PASSWORD: 'x', WATCHLOG_SECRET_KEY: KEY })).toThrow(
      /WATCHLOG_DB_HOST is required/,
    );
    for (const port of ['0', '70000', '54x', '-1'])
      expect(() => resolveDatabase({ ...parts('x'), WATCHLOG_DB_PORT: port })).toThrow(
        new RegExp(`Invalid WATCHLOG_DB_PORT: ${port}`),
      );
    // Development: the parts win over the development database too.
    expect(
      loadConfig({ NODE_ENV: 'development', WATCHLOG_DB_PASSWORD: 'dev/pass' }).database,
    ).toMatchObject({ host: '127.0.0.1', port: 54320, password: 'dev/pass' });
  });

  it('Cloud: the owner in DATABASE_SYSTEM_URL, checked the same way, and never the same role', () => {
    const app = 'postgres://watchlog_app:a1b2@postgres:5432/watchlog';
    const owner = 'postgres://watchlog:c3d4@postgres:5432/watchlog';
    const cloud = {
      WATCHLOG_EDITION: 'cloud',
      WATCHLOG_SECRET_KEY: KEY,
      WATCHLOG_PUBLIC_URL: 'https://cloud.example.com',
    };
    const c = loadConfig({ ...cloud, DATABASE_URL: app, DATABASE_SYSTEM_URL: owner });
    expect(c.databaseSystem).toEqual({ connectionString: owner });
    expect(() =>
      loadConfig({
        ...cloud,
        DATABASE_URL: app,
        DATABASE_SYSTEM_URL: 'postgres://watchlog:a/b@h/db',
      }),
    ).toThrow(/^DATABASE_SYSTEM_URL can't be read as a URL/);
    // The parts naming the owner's role are the owner, however they are written.
    expect(() =>
      loadConfig({
        ...cloud,
        ...parts('c3d4'),
        DATABASE_SYSTEM_URL: owner,
      }),
    ).toThrow(/must be the watchlog_app role/);
    expect(loadOwnerDatabase({ ...cloud, DATABASE_SYSTEM_URL: owner })).toEqual({
      connectionString: owner,
    });
    // migrate's grants go to the request path's role.
    expect(loadAppRoleName({ DATABASE_URL: app })).toBe('watchlog_app');
    expect(loadAppRoleName({ ...parts('x'), WATCHLOG_DB_USER: 'app_role' })).toBe('app_role');
    expect(loadAppRoleName({ DATABASE_URL: 'postgres://watchlog_app:a/b@h/db' })).toBe(
      'watchlog_app',
    );
    expect(loadAppRoleName({})).toBe('watchlog_app');
  });

  it('describes a failure without the password, and says why a URL password may be wrong', () => {
    const conn = resolveDatabase(parts('top/secret#1'))!;
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(describeDbError(refused, conn)).toBe(
      'PostgreSQL is not reachable at postgres:5432. For local development run `pnpm infra:up`.',
    );
    const auth = Object.assign(new Error('password authentication failed for user "watchlog"'), {
      code: '28P01',
    });
    expect(describeDbError(auth, conn)).toBe('password authentication failed for user "watchlog"');
    const fromUrl = describeDbError(auth, {
      connectionString: 'postgres://watchlog:ab%25cd@postgres:5432/watchlog',
    });
    expect(fromUrl).toMatch(/must be URL-encoded; or set it on its own in WATCHLOG_DB_PASSWORD/);
    expect(fromUrl).not.toContain('ab%25cd');
    expect(describeDbError(Object.assign(new Error('x'), { code: '3D000' }), conn)).toBe(
      'The database does not exist on postgres:5432.',
    );
  });
});

/** Real logins: a role with each password, through the parts and through an encoded URL. */
describe('the database setting against PostgreSQL (ADR-284)', () => {
  const testUrl = inject('databaseUrl');
  const base = new URL(testUrl);
  const ROLE = 'wl_password_chars';
  const admin = new pg.Client({ connectionString: testUrl });

  beforeAll(async () => {
    await admin.connect();
  });
  afterAll(async () => {
    await admin.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {});
    await admin.end();
  });

  it('logs in with every password, set on its own and in an encoded URL', async () => {
    await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await admin.query(`CREATE ROLE ${ROLE} LOGIN`);
    for (const password of PASSWORDS) {
      await admin.query(`ALTER ROLE ${ROLE} PASSWORD ${admin.escapeLiteral(password)}`);
      const env = {
        WATCHLOG_DB_HOST: base.hostname,
        WATCHLOG_DB_PORT: base.port || '5432',
        WATCHLOG_DB_USER: ROLE,
        WATCHLOG_DB_PASSWORD: password,
        WATCHLOG_DB_NAME: base.pathname.slice(1),
      };
      const encoded = new URL(testUrl);
      encoded.username = ROLE;
      encoded.password = encodeURIComponent(password);
      for (const conn of [
        resolveDatabase(env)!,
        resolveDatabase({ DATABASE_URL: encoded.toString() })!,
      ]) {
        const db = createDb(conn);
        try {
          const { rows } = await db.executeQuery<{ who: string }>({
            sql: 'select current_user as who',
            parameters: [],
            query: { kind: 'RawNode' } as never,
            queryId: { queryId: 'who' },
          });
          expect(rows[0]!.who, password).toBe(ROLE);
        } finally {
          await db.destroy();
        }
      }
    }
  });

  it('migrates and reads a licence through the parts (migrate, the anomaly-worker)', async () => {
    const env = {
      WATCHLOG_DB_HOST: base.hostname,
      WATCHLOG_DB_PORT: base.port || '5432',
      WATCHLOG_DB_USER: decodeURIComponent(base.username),
      WATCHLOG_DB_PASSWORD: decodeURIComponent(base.password),
      WATCHLOG_DB_NAME: base.pathname.slice(1),
    };
    // Applied already by the global setup: nothing left to run, through node-pg-migrate.
    expect(await migrateUp(loadOwnerDatabase(env))).toEqual([]);
    expect(typeof (await storedLicenseExists(tryLoadDatabase(env)))).toBe('boolean');
    expect(
      await storedLicenseExists(tryLoadDatabase({ DATABASE_URL: 'postgres://a:b/c@h/d' })),
    ).toBe(false);
  });
});
