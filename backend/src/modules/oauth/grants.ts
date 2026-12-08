// SPDX-License-Identifier: AGPL-3.0-only
// Grants, codes and tokens (ADR-274). A grant is one app connected by one user in one org,
// stored as an api_tokens row of kind `oauth`, so it reads exactly as a read API token of
// that user does (ADR-125): the public-route allowlist, the org, the limits, the MCP call
// log, revocation and removal with the user. Its tokens are opaque and stored as SHA-256:
//   - the authorization code: single use, 60 s; a second use revokes what the first made;
//   - access tokens: 1 hour, bound to the resource they were issued for (RFC 8707);
//   - refresh tokens (only with offline_access): rotated on every use; a rotated one used
//     again revokes the whole grant (RFC 9700 §4.14.2).
// The token endpoint runs before any org is known, so everything here is on the owner's
// connection; the consent and Settings routes check the user and their memberships first.
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { sha256 } from '../../lib/tokens.js';
import { themeOf, type CurrentUser, type Plan, type Role } from '../auth/sessions.js';
import { countMcpCalls } from '../mcp/calls.js';
import type { RequestToken } from '../api-tokens/service.js';
import { shortIp } from '../api-tokens/tokens.js';
import { isCimdClientId } from './cimd.js';
import type { OAuthClient } from './clients.js';
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_S,
  CODE_PREFIX,
  CODE_TTL_MS,
  GRANT_PREFIX,
  isAccessToken,
  isCode,
  isRefreshToken,
  MAX_GRANTS_PER_USER,
  OAuthError,
  parseScope,
  pkceMatches,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_MS,
  scopeString,
} from './model.js';

const value = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

export interface TokenAnswer {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

/** The name a grant is listed under: the app's, else its document's host. */
export function grantName(client: OAuthClient): string {
  if (client.name) return client.name.slice(0, 100);
  if (isCimdClientId(client.clientId)) return new URL(client.clientId).host.slice(0, 100);
  return 'An MCP app';
}

// ---------------------------------------------------------------- codes

export interface NewCode {
  client: OAuthClient;
  userId: string;
  orgId: string;
  redirectUri: string;
  redirectGiven: boolean;
  codeChallenge: string;
  offline: boolean;
  resource: string;
  now: Date;
}

export async function createCode(db: Database, c: NewCode): Promise<string> {
  const code = value(CODE_PREFIX);
  await db
    .insertInto('oauth_codes')
    .values({
      code_hash: sha256(code),
      org_id: c.orgId,
      user_id: c.userId,
      client_id: c.client.id,
      redirect_uri: c.redirectUri,
      redirect_uri_given: c.redirectGiven,
      code_challenge: c.codeChallenge,
      scope: scopeString(c.offline),
      resource: c.resource,
      created_at: c.now,
      expires_at: new Date(c.now.getTime() + CODE_TTL_MS),
    })
    .execute();
  return code;
}

// ---------------------------------------------------------------- issuing

type Trx = Parameters<Parameters<ReturnType<Database['transaction']>['execute']>[0]>[0];

async function issue(
  trx: Trx,
  grant: { id: string; orgId: string; offline: boolean },
  resource: string,
  now: Date,
): Promise<TokenAnswer> {
  const access = value(ACCESS_TOKEN_PREFIX);
  const rows = [
    {
      id: newId(),
      org_id: grant.orgId,
      grant_id: grant.id,
      kind: 'access',
      token_hash: sha256(access),
      resource,
      created_at: now,
      expires_at: new Date(now.getTime() + ACCESS_TOKEN_TTL_S * 1000),
    },
  ];
  let refresh: string | undefined;
  if (grant.offline) {
    refresh = value(REFRESH_TOKEN_PREFIX);
    rows.push({
      id: newId(),
      org_id: grant.orgId,
      grant_id: grant.id,
      kind: 'refresh',
      token_hash: sha256(refresh),
      resource,
      created_at: now,
      expires_at: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
    });
  }
  await trx.insertInto('oauth_tokens').values(rows).execute();
  // The grant lasts as long as its longest token: Settings shows it expired after that, and
  // the token upkeep deletes it 30 days later, as it does a token.
  const last = rows.reduce((m, r) => (r.expires_at > m ? r.expires_at : m), rows[0]!.expires_at);
  await trx
    .updateTable('api_tokens')
    .set({ expires_at: last })
    .where('id', '=', grant.id)
    .execute();
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_S,
    ...(refresh ? { refresh_token: refresh } : {}),
    scope: scopeString(grant.offline),
  };
}

/** Ends a grant at once: its tokens stop at the next request. */
export async function revokeGrantNow(
  db: Database | Trx,
  grantId: string,
  now: Date,
  by: string | null,
): Promise<boolean> {
  const updated = await db
    .updateTable('api_tokens')
    .set({ revoked_at: now, revoked_by: by, last_used_ip: shortIp('last_used_ip') })
    .where('id', '=', grantId)
    .where('kind', '=', 'oauth')
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) === 0) return false;
  await db.deleteFrom('oauth_tokens').where('grant_id', '=', grantId).execute();
  const row = await db
    .selectFrom('api_tokens')
    .select('org_id')
    .where('id', '=', grantId)
    .executeTakeFirstOrThrow();
  await db
    .insertInto('api_token_events')
    .values({
      id: newId(),
      token_id: grantId,
      org_id: row.org_id,
      at: now,
      kind: 'revoked',
      detail: JSON.stringify({ by }),
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  return true;
}

/** Whether the user still belongs to the org and may sign in. */
async function stillMember(db: Database | Trx, userId: string, orgId: string): Promise<boolean> {
  const row = await db
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('m.id')
    .where('m.user_id', '=', userId)
    .where('m.org_id', '=', orgId)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

/** A user's grants that can still be used, across orgs. */
export async function activeGrantCount(
  db: Database | Trx,
  userId: string,
  now: Date,
): Promise<number> {
  const { n } = await db
    .selectFrom('api_tokens')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('user_id', '=', userId)
    .where('kind', '=', 'oauth')
    .where('revoked_at', 'is', null)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now)]))
    .executeTakeFirstOrThrow();
  return Number(n);
}

/** The user's live grant of this app in this org, if any (a new consent replaces it). */
export async function existingGrant(
  db: Database | Trx,
  opts: { userId: string; orgId: string; clientId: string; now: Date },
): Promise<string | null> {
  const row = await db
    .selectFrom('api_tokens')
    .select('id')
    .where('user_id', '=', opts.userId)
    .where('org_id', '=', opts.orgId)
    .where('oauth_client_id', '=', opts.clientId)
    .where('kind', '=', 'oauth')
    .where('revoked_at', 'is', null)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', opts.now)]))
    .executeTakeFirst();
  return row?.id ?? null;
}

const GRANT_LIMIT_MESSAGE = `You have ${MAX_GRANTS_PER_USER} connected apps. Disconnect one in Settings → API tokens first.`;

export { GRANT_LIMIT_MESSAGE };

// ---------------------------------------------------------------- the token endpoint

export interface CodeExchange {
  client: OAuthClient;
  code: string | undefined;
  redirectUri: string | undefined;
  codeVerifier: string | undefined;
  resource: string | undefined;
  now: Date;
}

/** authorization_code: a code for a grant and its first tokens. */
export async function exchangeCode(db: Database, x: CodeExchange): Promise<TokenAnswer> {
  if (!x.code) throw new OAuthError('invalid_request', 'code is missing');
  if (!x.codeVerifier) throw new OAuthError('invalid_request', 'code_verifier is missing (PKCE)');
  if (!isCode(x.code)) throw new OAuthError('invalid_grant', 'The code is invalid or expired');
  const code = x.code;
  // Errors are returned, not thrown, so what they revoke is committed.
  const out = await db.transaction().execute(async (trx): Promise<TokenAnswer | OAuthError> => {
    const row = await trx
      .selectFrom('oauth_codes')
      .selectAll()
      .where('code_hash', '=', sha256(code))
      .forUpdate()
      .executeTakeFirst();
    if (!row) return new OAuthError('invalid_grant', 'The code is invalid or expired');
    if (row.used_at) {
      // A code used twice: whoever holds it may not be the app. Revoke what it made.
      if (row.grant_id) await revokeGrantNow(trx, row.grant_id, x.now, null);
      return new OAuthError('invalid_grant', 'The code was already used');
    }
    if (row.expires_at <= x.now)
      return new OAuthError('invalid_grant', 'The code is invalid or expired');
    if (row.client_id !== x.client.id) {
      return new OAuthError('invalid_grant', 'The code was issued to another app');
    }
    if (row.redirect_uri_given && x.redirectUri !== row.redirect_uri) {
      return new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request');
    }
    if (!pkceMatches(row.code_challenge, x.codeVerifier!)) {
      return new OAuthError('invalid_grant', 'code_verifier does not match the code_challenge');
    }
    if (x.resource !== undefined && x.resource !== row.resource) {
      return new OAuthError(
        'invalid_target',
        'The resource differs from the authorization request',
      );
    }
    await trx
      .updateTable('oauth_codes')
      .set({ used_at: x.now })
      .where('code_hash', '=', row.code_hash)
      .execute();
    if (!(await stillMember(trx, row.user_id, row.org_id))) {
      return new OAuthError(
        'invalid_grant',
        'The account no longer has access to this organization',
      );
    }
    // One grant per app, user and org: a new sign-in replaces the old one.
    await trx.selectFrom('users').select('id').where('id', '=', row.user_id).forUpdate().execute();
    const previous = await existingGrant(trx, {
      userId: row.user_id,
      orgId: row.org_id,
      clientId: x.client.id,
      now: x.now,
    });
    if (previous) await revokeGrantNow(trx, previous, x.now, row.user_id);
    if ((await activeGrantCount(trx, row.user_id, x.now)) >= MAX_GRANTS_PER_USER) {
      return new OAuthError('invalid_grant', GRANT_LIMIT_MESSAGE);
    }
    const offline = parseScope(row.scope)?.offline ?? false;
    const grantId = newId();
    await trx
      .insertInto('api_tokens')
      .values({
        id: grantId,
        org_id: row.org_id,
        user_id: row.user_id,
        name: grantName(x.client),
        token_hash: null,
        prefix: `${GRANT_PREFIX}${randomBytes(3).toString('base64url')}`,
        scope: 'read',
        kind: 'oauth',
        oauth_client_id: x.client.id,
        oauth_offline: offline,
        created_at: x.now,
      })
      .execute();
    await trx
      .insertInto('api_token_events')
      .values({
        id: newId(),
        token_id: grantId,
        org_id: row.org_id,
        at: x.now,
        kind: 'created',
        detail: JSON.stringify({ scope: row.scope, client: x.client.clientId.slice(0, 200) }),
      })
      .execute();
    await trx
      .updateTable('oauth_codes')
      .set({ grant_id: grantId })
      .where('code_hash', '=', row.code_hash)
      .execute();
    return issue(trx, { id: grantId, orgId: row.org_id, offline }, row.resource, x.now);
  });
  if (out instanceof OAuthError) throw out;
  return out;
}

export interface RefreshExchange {
  client: OAuthClient;
  refreshToken: string | undefined;
  scope: string | undefined;
  resource: string | undefined;
  now: Date;
}

/** refresh_token: the next access and refresh tokens; the presented one is spent. */
export async function refreshGrant(db: Database, x: RefreshExchange): Promise<TokenAnswer> {
  if (!x.refreshToken) throw new OAuthError('invalid_request', 'refresh_token is missing');
  if (!isRefreshToken(x.refreshToken)) {
    throw new OAuthError('invalid_grant', 'The refresh token is invalid, expired or revoked');
  }
  const presented = x.refreshToken;
  // Errors are returned, not thrown, so what they revoke is committed.
  const out = await db.transaction().execute(async (trx): Promise<TokenAnswer | OAuthError> => {
    const row = await trx
      .selectFrom('oauth_tokens as o')
      .innerJoin('api_tokens as t', 't.id', 'o.grant_id')
      .select([
        'o.id',
        'o.expires_at',
        'o.used_at',
        'o.resource',
        't.id as grant_id',
        't.org_id',
        't.user_id',
        't.oauth_client_id',
        't.oauth_offline',
        't.revoked_at',
      ])
      .where('o.token_hash', '=', sha256(presented))
      .where('o.kind', '=', 'refresh')
      .forUpdate()
      .executeTakeFirst();
    const invalid = () =>
      new OAuthError('invalid_grant', 'The refresh token is invalid, expired or revoked');
    if (!row || row.revoked_at) return invalid();
    if (row.oauth_client_id !== x.client.id) {
      return new OAuthError('invalid_grant', 'The refresh token was issued to another app');
    }
    if (row.used_at) {
      // A spent refresh token again: it leaked or was copied. End the grant (RFC 9700).
      await revokeGrantNow(trx, row.grant_id, x.now, null);
      return new OAuthError(
        'invalid_grant',
        'The refresh token was already used; the app was disconnected',
      );
    }
    if (row.expires_at <= x.now) return invalid();
    if (x.scope !== undefined) {
      const asked = parseScope(x.scope);
      if (!asked || (asked.offline && !row.oauth_offline)) {
        return new OAuthError(
          'invalid_scope',
          'A refresh can only keep or narrow the scope granted',
        );
      }
    }
    if (x.resource !== undefined && x.resource !== row.resource) {
      return new OAuthError('invalid_target', 'The refresh token is for another resource');
    }
    if (!(await stillMember(trx, row.user_id, row.org_id))) {
      await revokeGrantNow(trx, row.grant_id, x.now, null);
      return new OAuthError(
        'invalid_grant',
        'The account no longer has access to this organization',
      );
    }
    await trx
      .updateTable('oauth_tokens')
      .set({ used_at: x.now })
      .where('id', '=', row.id)
      .execute();
    // Spent refresh tokens are kept until they would have expired, to catch their reuse;
    // expired access tokens go.
    await trx
      .deleteFrom('oauth_tokens')
      .where('grant_id', '=', row.grant_id)
      .where('kind', '=', 'access')
      .where('expires_at', '<=', x.now)
      .execute();
    return issue(trx, { id: row.grant_id, orgId: row.org_id, offline: true }, row.resource, x.now);
  });
  if (out instanceof OAuthError) throw out;
  return out;
}

/**
 * RFC 7009: a refresh token ends its grant, an access token only itself. Unknown tokens, or
 * another app's, change nothing and get the same 200 (the RFC's §2.2).
 */
export async function revokeToken(
  db: Database,
  opts: { client: OAuthClient; token: string | undefined; now: Date },
): Promise<void> {
  const t = opts.token;
  if (!t) throw new OAuthError('invalid_request', 'token is missing');
  if (!isAccessToken(t) && !isRefreshToken(t)) return;
  const row = await db
    .selectFrom('oauth_tokens as o')
    .innerJoin('api_tokens as t', 't.id', 'o.grant_id')
    .select(['o.id', 'o.kind', 't.id as grant_id', 't.oauth_client_id'])
    .where('o.token_hash', '=', sha256(t))
    .executeTakeFirst();
  if (!row || row.oauth_client_id !== opts.client.id) return;
  if (row.kind === 'refresh') {
    await db.transaction().execute((trx) => revokeGrantNow(trx, row.grant_id, opts.now, null));
  } else {
    await db.deleteFrom('oauth_tokens').where('id', '=', row.id).execute();
  }
}

// ---------------------------------------------------------------- the resource server

export interface OAuthRequestToken extends RequestToken {
  oauth: { resource: string; clientId: string };
}

/**
 * The user and grant behind an access token, or null: unknown, expired, its grant revoked,
 * its user disabled or no longer in the org. Checked on every request, without a cache.
 */
export async function verifyAccessToken(
  db: Database,
  token: string,
  now: Date,
): Promise<{ token: OAuthRequestToken; user: CurrentUser } | null> {
  if (!isAccessToken(token)) return null;
  const row = await db
    .selectFrom('oauth_tokens as o')
    .innerJoin('api_tokens as t', 't.id', 'o.grant_id')
    .innerJoin('oauth_clients as c', 'c.id', 't.oauth_client_id')
    .innerJoin('users as u', 'u.id', 't.user_id')
    .innerJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 't.user_id').onRef('m.org_id', '=', 't.org_id'),
    )
    .innerJoin('orgs as g', 'g.id', 't.org_id')
    .select([
      'o.resource',
      't.id as token_id',
      't.name as token_name',
      't.prefix',
      't.scope',
      't.expires_at',
      't.last_used_at',
      'c.client_id',
      'u.id',
      'u.email',
      'u.name',
      'u.locale',
      'u.theme',
      'm.role',
      'g.id as org_id',
      'g.name as org_name',
      'g.slug as org_slug',
      'g.plan as org_plan',
    ])
    .where('o.token_hash', '=', sha256(token))
    .where('o.kind', '=', 'access')
    .where('o.expires_at', '>', now)
    .where('t.kind', '=', 'oauth')
    .where('t.revoked_at', 'is', null)
    .where('u.disabled_at', 'is', null)
    .executeTakeFirst();
  if (!row) return null;
  return {
    token: {
      id: row.token_id,
      name: row.token_name,
      prefix: row.prefix,
      scope: 'read',
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      public: false,
      oauth: { resource: row.resource, clientId: row.client_id },
    },
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      locale: row.locale,
      theme: themeOf(row.theme),
      role: row.role as Role,
      org: { id: row.org_id, name: row.org_name, slug: row.org_slug, plan: row.org_plan as Plan },
    },
  };
}

// ---------------------------------------------------------------- Settings → Connected apps

export type GrantStatus = 'active' | 'expired' | 'revoked';

export interface ConnectedAppView {
  id: string;
  name: string;
  /** The app's client ID: a URL for apps described by a document, else WatchLog's own ID. */
  clientId: string;
  /** Where its sign-ins return: the redirect host, or the local app. */
  redirectHost: string | null;
  orgId: string;
  orgName: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  lastUsedCountry: string | null;
  mcpCalls30d: number;
  offline: boolean;
  status: GrantStatus;
  revokedAt: string | null;
}

/** Revoked and ended grants stay listed for 30 days, as tokens do. */
const KEPT_MS = 30 * 86_400_000;

/**
 * The user's grants in every org they still belong to (an app connected in one org is still
 * theirs to see and disconnect from another): newest first, usable ones first.
 */
export async function listGrants(
  db: Database,
  userId: string,
  now: Date,
): Promise<ConnectedAppView[]> {
  const kept = new Date(now.getTime() - KEPT_MS);
  const rows = await db
    .selectFrom('api_tokens as t')
    .innerJoin('oauth_clients as c', 'c.id', 't.oauth_client_id')
    .innerJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 't.user_id').onRef('m.org_id', '=', 't.org_id'),
    )
    .innerJoin('orgs as g', 'g.id', 't.org_id')
    .select([
      't.id',
      't.name',
      't.created_at',
      't.expires_at',
      't.last_used_at',
      't.last_used_ip',
      shortIp('t.last_used_ip').as('last_used_ip_short'),
      't.last_used_country',
      't.revoked_at',
      't.oauth_offline',
      'c.client_id',
      'c.redirect_uris',
      'g.id as org_id',
      'g.name as org_name',
    ])
    .where('t.user_id', '=', userId)
    .where('t.kind', '=', 'oauth')
    .where((eb) =>
      eb.or([
        eb('t.revoked_at', '>', kept),
        eb.and([
          eb('t.revoked_at', 'is', null),
          eb.or([eb('t.expires_at', 'is', null), eb('t.expires_at', '>', kept)]),
        ]),
      ]),
    )
    .orderBy('t.created_at', 'desc')
    .execute();
  const calls = await countMcpCalls(
    db,
    rows.map((r) => r.id),
    now,
  );
  const views = rows.map((r): ConnectedAppView => {
    const status: GrantStatus = r.revoked_at
      ? 'revoked'
      : r.expires_at && r.expires_at <= now
        ? 'expired'
        : 'active';
    const first = r.redirect_uris[0];
    let redirectHost: string | null = null;
    if (first && URL.canParse(first)) {
      const u = new URL(first);
      redirectHost =
        u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname : u.protocol.slice(0, -1);
    }
    return {
      id: r.id,
      name: r.name,
      clientId: r.client_id,
      redirectHost,
      orgId: r.org_id,
      orgName: r.org_name,
      createdAt: r.created_at.toISOString(),
      lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
      lastUsedIp: status === 'active' ? r.last_used_ip : r.last_used_ip_short,
      lastUsedCountry: r.last_used_country,
      mcpCalls30d: calls.get(r.id) ?? 0,
      offline: r.oauth_offline,
      status,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    };
  });
  return [
    ...views.filter((v) => v.status === 'active'),
    ...views.filter((v) => v.status !== 'active'),
  ];
}

/** Disconnects one of the user's apps; null when it isn't theirs (in an org they're in). */
export async function disconnectGrant(
  db: Database,
  opts: { userId: string; id: string; now: Date },
): Promise<{ revoked: boolean } | null> {
  const row = await db
    .selectFrom('api_tokens as t')
    .innerJoin('memberships as m', (join) =>
      join.onRef('m.user_id', '=', 't.user_id').onRef('m.org_id', '=', 't.org_id'),
    )
    .select(['t.id'])
    .where('t.id', '=', opts.id)
    .where('t.user_id', '=', opts.userId)
    .where('t.kind', '=', 'oauth')
    .executeTakeFirst();
  if (!row) return null;
  const revoked = await db
    .transaction()
    .execute((trx) => revokeGrantNow(trx, row.id, opts.now, opts.userId));
  return { revoked };
}

// ---------------------------------------------------------------- upkeep

/** Deletes expired codes and spent or expired tokens; grants go with the token upkeep. */
export async function deleteOldOAuthRows(db: Database, now: Date): Promise<number> {
  const codes = await db
    .deleteFrom('oauth_codes')
    .where('expires_at', '<', new Date(now.getTime() - 3_600_000))
    .executeTakeFirst();
  const tokens = await db
    .deleteFrom('oauth_tokens')
    .where('expires_at', '<=', now)
    .executeTakeFirst();
  return Number(codes.numDeletedRows) + Number(tokens.numDeletedRows);
}

/** For tests and the upkeep's log: how many live tokens a grant has. */
export async function liveTokenCount(db: Database, grantId: string, now: Date): Promise<number> {
  const r = await sql<{ n: string }>`
    SELECT count(*) AS n FROM oauth_tokens WHERE grant_id = ${grantId} AND expires_at > ${now}
      AND used_at IS NULL`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
}
