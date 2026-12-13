// SPDX-License-Identifier: AGPL-3.0-only
// Where PostgreSQL is (ADR-284): DATABASE_URL, or its parts on their own, so that a password
// never has to be URL-encoded.
//
//   WATCHLOG_DB_HOST, WATCHLOG_DB_PORT, WATCHLOG_DB_USER, WATCHLOG_DB_PASSWORD, WATCHLOG_DB_NAME
//
// Each part that is set wins over the same part of DATABASE_URL; the rest comes from the URL,
// its TLS settings (`?sslmode=`) included. Without the URL, the host is required and the port,
// user and database default to 5432, watchlog and watchlog. DATABASE_URL alone is handed to
// pg as it always was, after one check: a URL that can't be read stops the start with one
// line saying why, never with the URL (its password).
import type pg from 'pg';
import { parseIntoClientConfig } from 'pg-connection-string';

/** A connection pg, Kysely and node-pg-migrate take as it is: a URL, or the parts. */
export type DbConnection = pg.ClientConfig;

/** A setting that stops the start: its message is one line and never holds a password. */
export class DatabaseConfigError extends Error {}

const PARTS = {
  host: 'WATCHLOG_DB_HOST',
  port: 'WATCHLOG_DB_PORT',
  user: 'WATCHLOG_DB_USER',
  password: 'WATCHLOG_DB_PASSWORD',
  database: 'WATCHLOG_DB_NAME',
} as const;

/** The variables that hold the parts, for messages and docs. */
export const DB_PART_VARIABLES = Object.values(PARTS);

const set = (v: string | undefined): v is string => v !== undefined && v !== '';

/**
 * Why a database URL can't be used as it is, or null. `new URL` refuses what pg refuses
 * ("Invalid URL": a `/`, `#` or `?` in the password); a password that starts with digits and
 * then a `/` parses, but as a port and a database named `…@host:port/db`, so an `@` in the
 * path means the same. A `%` that decodes to something else can't be seen here: PostgreSQL
 * then refuses the password, and describeDbError says why.
 */
function unreadable(url: string): boolean {
  // pg also takes a socket path or a libpq keyword string; those have no URL to check.
  if (!/^postgres(ql)?:\/\//i.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  return parsed.pathname.includes('@') || parsed.hostname === '';
}

function unreadableError(name: string): DatabaseConfigError {
  return new DatabaseConfigError(
    `${name} can't be read as a URL: a password with characters such as / # ? % @ : must be URL-encoded there, or set it on its own in WATCHLOG_DB_PASSWORD (with WATCHLOG_DB_HOST, WATCHLOG_DB_USER and WATCHLOG_DB_NAME)`,
  );
}

/** Checks a URL setting (DATABASE_URL, DATABASE_SYSTEM_URL) and returns it as a connection. */
export function urlConnection(name: string, url: string): DbConnection {
  if (unreadable(url)) throw unreadableError(name);
  return { connectionString: url };
}

/**
 * The connection from DATABASE_URL and the WATCHLOG_DB_* parts, or null when neither is set.
 * `fallbackUrl` stands in for an unset DATABASE_URL (the development database).
 */
export function resolveDatabase(env: NodeJS.ProcessEnv, fallbackUrl?: string): DbConnection | null {
  const url = set(env.DATABASE_URL) ? env.DATABASE_URL : fallbackUrl;
  const parts = Object.entries(PARTS).filter(([, name]) => set(env[name]));
  if (!parts.length) return url === undefined ? null : urlConnection('DATABASE_URL', url);

  let base: DbConnection = {};
  if (url !== undefined) {
    if (unreadable(url)) throw unreadableError('DATABASE_URL');
    // The URL's own reading (sslmode and the rest), with no URL left for pg to read again.
    base = parseIntoClientConfig(url) as DbConnection;
  }
  const conn: DbConnection = { ...base };
  for (const [key, name] of parts) {
    const value = env[name]!;
    if (key === 'port') {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new DatabaseConfigError(`Invalid ${name}: ${value} (expected a port, 1 to 65535)`);
      }
      conn.port = port;
    } else {
      (conn as Record<string, unknown>)[key] = value;
    }
  }
  if (!set(conn.host)) {
    throw new DatabaseConfigError(
      `WATCHLOG_DB_HOST is required when the database is set by its parts (or set DATABASE_URL)`,
    );
  }
  conn.port ??= 5432;
  conn.user ??= 'watchlog';
  conn.database ??= 'watchlog';
  return conn;
}

/** Host, port, user and database of a connection, for messages and comparisons; no password. */
export function endpoint(conn: DbConnection): {
  host: string;
  port: number;
  user: string;
  database: string;
} {
  if (conn.connectionString !== undefined) {
    const u = URL.canParse(conn.connectionString) ? new URL(conn.connectionString) : null;
    let user: string;
    try {
      user = decodeURIComponent(u?.username ?? '');
    } catch {
      user = u?.username ?? '';
    }
    return {
      host: u?.hostname ?? '',
      port: Number(u?.port || 5432),
      user,
      database: (u?.pathname ?? '').replace(/^\//, ''),
    };
  }
  return {
    host: conn.host ?? '',
    port: Number(conn.port ?? 5432),
    user: conn.user ?? '',
    database: conn.database ?? '',
  };
}

/** Where a connection goes, for a message: `host:port`, or "the configured host". */
export function describeTarget(conn: DbConnection): string {
  const { host, port } = endpoint(conn);
  return host ? `${host}:${port}` : 'the configured host';
}
