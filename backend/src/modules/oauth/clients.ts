// SPDX-License-Identifier: AGPL-3.0-only
// The apps that may ask for access (ADR-274), installation-wide (oauth_clients):
//   - registered with RFC 7591 (POST /oauth/register): public clients by default, or with a
//     secret when they ask for client_secret_post or client_secret_basic;
//   - described by a client ID metadata document at an https URL, fetched when first seen
//     and again once its cache lifetime has passed.
// Every read and write here is on the owner's connection: an app is not an org's data, and
// the token endpoint runs before any org is known (ADR-174).
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { safeEqual, sha256 } from '../../lib/tokens.js';
import {
  CimdError,
  type CimdFetcher,
  clientName,
  isCimdClientId,
  MAX_REDIRECT_URIS,
} from './cimd.js';
import {
  CLIENT_ID_PREFIX,
  CLIENT_SECRET_PREFIX,
  OAuthError,
  parseScope,
  redirectUriProblem,
  UNUSED_CLIENT_KEPT_MS,
} from './model.js';

export type AuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';
const AUTH_METHODS: readonly AuthMethod[] = ['none', 'client_secret_post', 'client_secret_basic'];

export interface OAuthClient {
  id: string;
  clientId: string;
  kind: 'dcr' | 'cimd';
  name: string | null;
  clientUri: string | null;
  redirectUris: string[];
  authMethod: AuthMethod;
  secretHash: Buffer | null;
}

function columns(db: Database) {
  return db
    .selectFrom('oauth_clients')
    .select([
      'id',
      'client_id',
      'kind',
      'client_name',
      'client_uri',
      'redirect_uris',
      'token_endpoint_auth_method',
      'client_secret_hash',
      'metadata_expires_at',
    ]);
}
type Row = Awaited<ReturnType<ReturnType<typeof columns>['executeTakeFirstOrThrow']>>;

const toClient = (r: Row): OAuthClient => ({
  id: r.id,
  clientId: r.client_id,
  kind: r.kind as 'dcr' | 'cimd',
  name: r.client_name,
  clientUri: r.client_uri,
  redirectUris: r.redirect_uris,
  authMethod: r.token_endpoint_auth_method as AuthMethod,
  secretHash: r.client_secret_hash,
});

/** A client WatchLog already knows, by its client_id. */
export async function findClient(db: Database, clientId: string): Promise<OAuthClient | null> {
  const row = await columns(db).where('client_id', '=', clientId).executeTakeFirst();
  return row ? toClient(row) : null;
}

export async function findClientById(db: Database, id: string): Promise<OAuthClient | null> {
  const row = await columns(db).where('id', '=', id).executeTakeFirst();
  return row ? toClient(row) : null;
}

/**
 * The client an authorization request names: a registered one, or a metadata document's,
 * fetched (or fetched again once its cache lifetime passed) and stored. A document that
 * can't be fetched or doesn't hold refuses the request; a stale copy is never used.
 */
export async function resolveClient(
  db: Database,
  cimd: CimdFetcher,
  clientId: string,
  now: Date,
): Promise<OAuthClient> {
  if (!clientId) throw new OAuthError('invalid_request', 'client_id is missing');
  if (!isCimdClientId(clientId)) {
    const found = await findClient(db, clientId);
    if (!found || found.kind !== 'dcr') {
      throw new OAuthError('invalid_client', 'This app is not registered with this WatchLog');
    }
    return found;
  }
  const cached = await columns(db).where('client_id', '=', clientId).executeTakeFirst();
  if (cached && cached.metadata_expires_at && cached.metadata_expires_at > now) {
    return toClient(cached);
  }
  let fetched;
  try {
    fetched = await cimd.fetch(clientId);
  } catch (err) {
    if (err instanceof CimdError) {
      throw new OAuthError('invalid_client', `The app's metadata document: ${err.message}`);
    }
    throw err;
  }
  const { document, ttlMs } = fetched;
  const expires = new Date(now.getTime() + ttlMs);
  const row = await db
    .insertInto('oauth_clients')
    .values({
      id: newId(),
      client_id: clientId,
      kind: 'cimd',
      client_name: document.name,
      client_uri: document.clientUri,
      redirect_uris: document.redirectUris,
      token_endpoint_auth_method: 'none',
      metadata_expires_at: expires,
    })
    .onConflict((oc) =>
      oc.column('client_id').doUpdateSet({
        client_name: document.name,
        client_uri: document.clientUri,
        redirect_uris: document.redirectUris,
        metadata_expires_at: expires,
      }),
    )
    .returning([
      'id',
      'client_id',
      'kind',
      'client_name',
      'client_uri',
      'redirect_uris',
      'token_endpoint_auth_method',
      'client_secret_hash',
      'metadata_expires_at',
    ])
    .executeTakeFirstOrThrow();
  return toClient(row);
}

/** Records that a client was used, so the upkeep keeps it. */
export async function touchClient(db: Database, id: string, now: Date): Promise<void> {
  await db
    .updateTable('oauth_clients')
    .set({ last_used_at: now })
    .where('id', '=', id)
    .where((eb) =>
      eb.or([
        eb('last_used_at', 'is', null),
        eb('last_used_at', '<', new Date(now.getTime() - 60_000)),
      ]),
    )
    .execute();
}

// ---------------------------------------------------------------- registration (RFC 7591)

export interface RegistrationAnswer {
  client_id: string;
  client_id_issued_at: number;
  client_secret?: string;
  client_secret_expires_at?: number;
  client_name?: string;
  client_uri?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: AuthMethod;
  scope: string;
}

const GRANT_TYPES = ['authorization_code', 'refresh_token'];

/** Registers a client from an RFC 7591 request; refused with the RFC's error codes. */
export async function registerClient(
  db: Database,
  body: unknown,
  ip: string | null,
  now: Date,
): Promise<RegistrationAnswer> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new OAuthError('invalid_client_metadata', 'The registration must be a JSON object');
  }
  const req = body as Record<string, unknown>;
  const uris = req.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    throw new OAuthError(
      'invalid_redirect_uri',
      `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs`,
    );
  }
  for (const u of uris) {
    const problem = redirectUriProblem(u);
    if (problem) throw new OAuthError('invalid_redirect_uri', `redirect_uris: ${problem}`);
  }
  const method = (req.token_endpoint_auth_method ?? 'none') as AuthMethod;
  if (!AUTH_METHODS.includes(method)) {
    throw new OAuthError(
      'invalid_client_metadata',
      'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic',
    );
  }
  const lists: [string, readonly string[]][] = [
    ['grant_types', GRANT_TYPES],
    ['response_types', ['code']],
  ];
  for (const [field, allowed] of lists) {
    const v = req[field];
    if (v === undefined) continue;
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && allowed.includes(x))) {
      throw new OAuthError('invalid_client_metadata', `${field} may only be ${allowed.join(', ')}`);
    }
  }
  if (req.scope !== undefined && (typeof req.scope !== 'string' || !parseScope(req.scope))) {
    throw new OAuthError('invalid_client_metadata', 'scope may only be read and offline_access');
  }
  const name = clientName(req.client_name);
  const clientUri =
    typeof req.client_uri === 'string' &&
    req.client_uri.length <= 2048 &&
    URL.canParse(req.client_uri) &&
    new URL(req.client_uri).protocol === 'https:'
      ? req.client_uri
      : null;
  const clientId = `${CLIENT_ID_PREFIX}${randomBytes(16).toString('base64url')}`;
  const secret =
    method === 'none' ? null : `${CLIENT_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
  const redirectUris = [...new Set(uris as string[])];
  await db
    .insertInto('oauth_clients')
    .values({
      id: newId(),
      client_id: clientId,
      kind: 'dcr',
      client_name: name,
      client_uri: clientUri,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: method,
      client_secret_hash: secret ? sha256(secret) : null,
      registered_ip: ip,
      created_at: now,
    })
    .execute();
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    ...(name ? { client_name: name } : {}),
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: redirectUris,
    grant_types: GRANT_TYPES,
    response_types: ['code'],
    token_endpoint_auth_method: method,
    scope: 'read offline_access',
  };
}

// ---------------------------------------------------------------- client authentication

export interface ClientCredentials {
  clientId: string | undefined;
  secret: string | undefined;
  /** The secret came in the Authorization header (client_secret_basic). */
  basic: boolean;
}

/** client_id and client_secret from the Authorization header or the form (RFC 6749 §2.3.1). */
export function credentialsOf(
  authorization: string | undefined,
  form: Record<string, string | undefined>,
): ClientCredentials {
  const m = authorization ? /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(authorization) : null;
  if (m) {
    const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon > 0) {
      const dec = (s: string) => {
        try {
          return decodeURIComponent(s.replace(/\+/g, ' '));
        } catch {
          return s;
        }
      };
      return {
        clientId: dec(decoded.slice(0, colon)),
        secret: dec(decoded.slice(colon + 1)),
        basic: true,
      };
    }
  }
  return { clientId: form.client_id, secret: form.client_secret, basic: false };
}

/**
 * The client a token or revocation request comes from, authenticated as it registered:
 * a public client by its client_id alone (its codes are bound by PKCE), a confidential one
 * with its secret. Answers invalid_client (401) otherwise.
 */
export async function authenticateClient(
  db: Database,
  creds: ClientCredentials,
  formClientId: string | undefined,
): Promise<OAuthClient> {
  const id = creds.clientId;
  if (!id) throw new OAuthError('invalid_client', 'client_id is missing');
  if (creds.basic && formClientId !== undefined && formClientId !== id) {
    throw new OAuthError('invalid_client', 'client_id differs from the Authorization header');
  }
  const client = await findClient(db, id);
  if (!client)
    throw new OAuthError('invalid_client', 'This app is not registered with this WatchLog');
  if (client.authMethod === 'none') return client;
  if (!creds.secret) throw new OAuthError('invalid_client', 'This app must authenticate');
  const wanted = client.authMethod === 'client_secret_basic';
  if (wanted !== creds.basic) {
    throw new OAuthError(
      'invalid_client',
      `This app registered ${client.authMethod}: send the secret that way`,
    );
  }
  const given = sha256(creds.secret).toString('hex');
  if (!client.secretHash || !safeEqual(given, client.secretHash.toString('hex'))) {
    throw new OAuthError('invalid_client', 'The client secret is wrong');
  }
  return client;
}

// ---------------------------------------------------------------- upkeep

/** Deletes clients never used 30 days after they were registered or first fetched. */
export async function pruneUnusedClients(db: Database, now: Date): Promise<number> {
  const res = await db
    .deleteFrom('oauth_clients')
    .where('last_used_at', 'is', null)
    .where('created_at', '<', new Date(now.getTime() - UNUSED_CLIENT_KEPT_MS))
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('api_tokens as t')
            .select(sql`1`.as('one'))
            .whereRef('t.oauth_client_id', '=', 'oauth_clients.id'),
        ),
      ),
    )
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}
