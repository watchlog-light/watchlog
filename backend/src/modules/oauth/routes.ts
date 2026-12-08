// SPDX-License-Identifier: AGPL-3.0-only
// OAuth 2.1 for the MCP server (ADR-274). Two groups of routes:
//
// At the root (the web image's Caddy forwards them), no session:
//   GET  /.well-known/oauth-protected-resource[/mcp]  RFC 9728: the resource and its issuer
//   GET  /.well-known/oauth-authorization-server       RFC 8414: the endpoints
//   GET  /.well-known/openai-apps-challenge            ChatGPT's domain check, when set
//   POST /oauth/register                               RFC 7591, JSON, limited per address
//   POST /oauth/token                                  RFC 6749, form-encoded
//   POST /oauth/revoke                                 RFC 7009, form-encoded
// Their answers are RFC 6749 JSON errors, never problem documents. The per-address limits
// never apply to the AI assistants' published ranges (assistant-ranges.ts).
//
// Under /api/v1, session only (a token can't reach them: they aren't tagged `public`):
//   GET  /oauth/authorize    the consent page's question: which app, where it returns, orgs
//   POST /oauth/authorize    the user's answer: a code, or access_denied, back to the app
//   GET  /oauth/grants       Settings → API tokens → Connected apps
//   DELETE /oauth/grants/:id disconnect one
//
// /oauth/authorize itself (the authorization endpoint) is a dashboard page: it asks for
// the normal sign-in (password, 2FA, GitHub or Google in Cloud) and comes back after it.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { BlockList } from 'node:net';
import { isIP } from 'node:net';
import { Type } from 'typebox';
import type { Edition } from '../../config.js';
import type { Database } from '../../db/index.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { TOKEN_SCOPE_MESSAGE } from '../../plugins/api-token.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import type { SettingsService } from '../settings/service.js';
import { storableIp } from '../api-tokens/tokens.js';
import {
  AUTHORIZE_PARAMS,
  authorizeParams,
  checkAuthorize,
  type AuthorizeParams,
} from './authorize.js';
import type { CimdFetcher } from './cimd.js';
import { authenticateClient, credentialsOf, registerClient, touchClient } from './clients.js';
import {
  activeGrantCount,
  createCode,
  disconnectGrant,
  existingGrant,
  exchangeCode,
  GRANT_LIMIT_MESSAGE,
  listGrants,
  refreshGrant,
  revokeToken,
} from './grants.js';
import {
  isOwnResource,
  MAX_GRANTS_PER_USER,
  OAUTH_PATHS,
  OAuthError,
  oauthUrls,
  READ_SCOPE,
  redirectTarget,
  redirectWith,
  SCOPES_SUPPORTED,
  type OAuthUrls,
} from './model.js';

export { mcpChallenge } from './model.js';

/** Registrations per address and hour, outside the assistants' ranges. */
export const REGISTRATIONS_PER_HOUR = 20;
/** Token and revocation requests per address and minute, outside the assistants' ranges. */
export const TOKEN_REQUESTS_PER_MINUTE = 120;
const FORM_BODY_LIMIT = 16 * 1024;
const JSON_BODY_LIMIT = 16 * 1024;

/**
 * The instance's public address: the configured one (WATCHLOG_PUBLIC_URL or Settings), else
 * the address this request came to. Cloud always has one (config.ts).
 */
export async function publicBase(
  request: FastifyRequest,
  settings: Pick<SettingsService, 'publicUrl'>,
): Promise<string> {
  const configured = (await settings.publicUrl()).value;
  if (configured) return configured.replace(/\/+$/, '');
  return `${request.secureCookie ? 'https' : 'http'}://${request.host}`;
}

/** Whether an address is in one of the ranges the per-address limits leave alone. */
export function isExempt(ranges: BlockList, address: string): boolean {
  const bare = address.startsWith('::ffff:') ? address.slice(7) : address;
  const family = isIP(bare);
  return family !== 0 && ranges.check(bare, family === 6 ? 'ipv6' : 'ipv4');
}

export function protectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [READ_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'WatchLog',
    resource_documentation: 'https://watchlog.io/docs/mcp',
  };
}

export function authorizationServerMetadata(urls: OAuthUrls) {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    scopes_supported: [...SCOPES_SUPPORTED],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: [
      'none',
      'client_secret_post',
      'client_secret_basic',
    ],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: 'https://watchlog.io/docs/mcp',
  };
}

// Browser-based MCP clients (MCP Inspector) read the metadata and use the token endpoint
// from another origin: no cookies are involved, so any origin may.
function cors(reply: FastifyReply) {
  reply
    .header('access-control-allow-origin', '*')
    .header('access-control-allow-methods', 'GET, POST, OPTIONS')
    .header('access-control-allow-headers', 'authorization, content-type, mcp-protocol-version')
    .header('access-control-max-age', '86400');
}

function sendOAuthError(reply: FastifyReply, err: OAuthError) {
  reply.code(err.status).header('cache-control', 'no-store').header('pragma', 'no-cache');
  if (err.status === 401 && err.code === 'invalid_client') {
    reply.header('www-authenticate', 'Basic realm="WatchLog"');
  }
  return reply.send(err.body());
}

/** One form field, or undefined; a repeated field is a malformed request (RFC 6749 §3.2). */
function field(body: Record<string, unknown>, name: string): string | undefined {
  const v = body[name];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') {
    throw new OAuthError('invalid_request', `${name} must be sent once`);
  }
  return v;
}

export interface OAuthServerOptions {
  systemDb: Database;
  settings: Pick<SettingsService, 'publicUrl'>;
  cimd: CimdFetcher;
  exempt: BlockList;
  now?: () => Date;
}

/** The root endpoints: metadata, registration, token, revocation. */
export async function registerOAuthServer(
  app: FastifyInstance,
  opts: OAuthServerOptions,
): Promise<void> {
  const now = opts.now ?? (() => new Date());
  const db = opts.systemDb;
  const urlsFor = async (request: FastifyRequest) =>
    oauthUrls(await publicBase(request, opts.settings));

  await app.register(async (scope) => {
    // Form bodies for the token and revocation endpoints, only here (RFC 6749 §3.2): the rest
    // of the API keeps refusing them, as before (CSRF, ADR-034).
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: FORM_BODY_LIMIT },
      (_req, body, done) => {
        const out: Record<string, string | string[]> = {};
        for (const [k, v] of new URLSearchParams(body as string)) {
          const had = out[k];
          out[k] = had === undefined ? v : Array.isArray(had) ? [...had, v] : [had, v];
        }
        done(null, out);
      },
    );
    // Malformed bodies get an OAuth error, not a problem document.
    scope.setErrorHandler((err, request, reply) => {
      cors(reply);
      if (err instanceof OAuthError) return sendOAuthError(reply, err);
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      if (status >= 400 && status < 500) {
        return sendOAuthError(
          reply,
          new OAuthError(
            'invalid_request',
            status === 415
              ? 'Send application/x-www-form-urlencoded (token, revocation) or application/json (registration)'
              : 'The request body could not be read',
          ),
        );
      }
      request.log.error({ err }, 'OAuth endpoint failed');
      return sendOAuthError(reply, new OAuthError('server_error', 'Something went wrong'));
    });

    const perAddress = (max: number, timeWindow: number, name: string) => {
      const limit = scope.createRateLimit({
        max,
        timeWindow,
        keyGenerator: (request) => `oauth-${name}:${request.clientIp}`,
      });
      return async (request: FastifyRequest): Promise<OAuthError | null> => {
        if (isExempt(opts.exempt, request.clientIp)) return null;
        const l = await limit(request);
        return !l.isAllowed && l.isExceeded
          ? new OAuthError(
              'temporarily_unavailable',
              `Too many requests from this address; retry in ${l.ttlInSeconds} s`,
              429,
            )
          : null;
      };
    };
    const registrationLimit = perAddress(REGISTRATIONS_PER_HOUR, 3_600_000, 'register');
    const tokenLimit = perAddress(TOKEN_REQUESTS_PER_MINUTE, 60_000, 'token');

    const hidden = { schema: { hide: true } };
    const options = (path: string) =>
      scope.options(path, hidden, async (_request, reply) => {
        cors(reply);
        return reply.code(204).send();
      });

    for (const path of [OAUTH_PATHS.protectedResource, `${OAUTH_PATHS.protectedResource}/mcp`]) {
      scope.get(path, hidden, async (request, reply) => {
        cors(reply);
        reply.header('cache-control', 'public, max-age=300');
        return protectedResourceMetadata(await urlsFor(request));
      });
      options(path);
    }
    scope.get(OAUTH_PATHS.authorizationServer, hidden, async (request, reply) => {
      cors(reply);
      reply.header('cache-control', 'public, max-age=300');
      return authorizationServerMetadata(await urlsFor(request));
    });
    options(OAUTH_PATHS.authorizationServer);

    scope.post(
      OAUTH_PATHS.register,
      { ...hidden, bodyLimit: JSON_BODY_LIMIT },
      async (request, reply) => {
        cors(reply);
        const limited = await registrationLimit(request);
        if (limited) return sendOAuthError(reply, limited);
        if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
          throw new OAuthError(
            'invalid_client_metadata',
            'Send the registration as application/json',
          );
        }
        const answer = await registerClient(db, request.body, storableIp(request.clientIp), now());
        return reply.code(201).header('cache-control', 'no-store').send(answer);
      },
    );
    options(OAUTH_PATHS.register);

    scope.post(OAUTH_PATHS.token, hidden, async (request, reply) => {
      cors(reply);
      const limited = await tokenLimit(request);
      if (limited) return sendOAuthError(reply, limited);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const grantType = field(body, 'grant_type');
      const creds = credentialsOf(request.headers.authorization, {
        client_id: field(body, 'client_id'),
        client_secret: field(body, 'client_secret'),
      });
      if (!grantType) throw new OAuthError('invalid_request', 'grant_type is missing');
      if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
        throw new OAuthError(
          'unsupported_grant_type',
          'WatchLog supports authorization_code and refresh_token',
        );
      }
      const client = await authenticateClient(db, creds, field(body, 'client_id'));
      const urls = await urlsFor(request);
      // The resource as the app spelled it; tokens are bound to the MCP server's own URL.
      let resource = field(body, 'resource');
      if (resource !== undefined) {
        if (!isOwnResource(urls, resource)) {
          throw new OAuthError(
            'invalid_target',
            `This WatchLog issues tokens for ${urls.resource} only`,
          );
        }
        resource = urls.resource;
      }
      const at = now();
      const answer =
        grantType === 'authorization_code'
          ? await exchangeCode(db, {
              client,
              code: field(body, 'code'),
              redirectUri: field(body, 'redirect_uri'),
              codeVerifier: field(body, 'code_verifier'),
              resource,
              now: at,
            })
          : await refreshGrant(db, {
              client,
              refreshToken: field(body, 'refresh_token'),
              scope: field(body, 'scope'),
              resource,
              now: at,
            });
      await touchClient(db, client.id, at);
      return reply.header('cache-control', 'no-store').header('pragma', 'no-cache').send(answer);
    });
    options(OAUTH_PATHS.token);

    scope.post(OAUTH_PATHS.revoke, hidden, async (request, reply) => {
      cors(reply);
      const limited = await tokenLimit(request);
      if (limited) return sendOAuthError(reply, limited);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const creds = credentialsOf(request.headers.authorization, {
        client_id: field(body, 'client_id'),
        client_secret: field(body, 'client_secret'),
      });
      const client = await authenticateClient(db, creds, field(body, 'client_id'));
      await revokeToken(db, { client, token: field(body, 'token'), now: now() });
      return reply.code(200).header('cache-control', 'no-store').send({});
    });
    options(OAUTH_PATHS.revoke);
  });
}

/** ChatGPT's domain check (WATCHLOG_OPENAI_APPS_CHALLENGE): the value, as plain text. */
export function registerAppsChallenge(app: FastifyInstance, value: string): void {
  app.get(OAUTH_PATHS.appsChallenge, { schema: { hide: true } }, async (_request, reply) =>
    reply.type('text/plain; charset=utf-8').header('cache-control', 'no-store').send(value),
  );
}

// ---------------------------------------------------------------- the consent page's API

/** The authorization request as the app sent it; unknown parameters are ignored (RFC 6749 §3.1). */
const ConsentQuery = Type.Object(
  Object.fromEntries(
    AUTHORIZE_PARAMS.map((k) => [k, Type.Optional(Type.String({ maxLength: 2048 }))]),
  ),
  { additionalProperties: true },
);

const ConsentSchema = Type.Union([
  Type.Object({
    kind: Type.Literal('consent'),
    client: Type.Object({
      name: Type.Union([Type.String(), Type.Null()]),
      clientId: Type.String(),
      /** registered: an app that registered itself; document: an app described at a URL. */
      registration: Type.Union([Type.Literal('registered'), Type.Literal('document')]),
      homepage: Type.Union([Type.String(), Type.Null()]),
    }),
    redirect: Type.Object({
      uri: Type.String(),
      host: Type.String(),
      /** The app runs on this computer (a loopback address or an app's own scheme). */
      local: Type.Boolean(),
      /** Every address the app registered is on this computer. */
      localOnly: Type.Boolean(),
    }),
    offline: Type.Boolean(),
    resource: Type.String(),
    orgs: Type.Array(Type.Object({ id: Type.String(), name: Type.String() })),
    orgId: Type.String(),
    /** The app is already connected in the current org: allowing replaces that connection. */
    replaces: Type.Boolean(),
    limitReached: Type.Boolean(),
  }),
  Type.Object({ kind: Type.Literal('redirect'), redirectTo: Type.String() }),
]);

const DecisionBody = Type.Object({
  params: Type.Record(Type.String(), Type.String()),
  decision: Type.Union([Type.Literal('allow'), Type.Literal('deny')]),
  orgId: Type.Optional(Type.String({ format: 'uuid' })),
});

const ConnectedAppSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  clientId: Type.String(),
  redirectHost: Type.Union([Type.String(), Type.Null()]),
  orgId: Type.String(),
  orgName: Type.String(),
  createdAt: Type.String(),
  lastUsedAt: Type.Union([Type.String(), Type.Null()]),
  lastUsedIp: Type.Union([Type.String(), Type.Null()]),
  lastUsedCountry: Type.Union([Type.String(), Type.Null()]),
  mcpCalls30d: Type.Integer(),
  offline: Type.Boolean(),
  status: Type.Union([Type.Literal('active'), Type.Literal('expired'), Type.Literal('revoked')]),
  revokedAt: Type.Union([Type.String(), Type.Null()]),
});

const TAGS = ['oauth'];

export const oauthApiRoutes: FastifyPluginAsyncTypebox<{
  systemDb: Database;
  settings: Pick<SettingsService, 'publicUrl'>;
  cimd: CimdFetcher;
  edition: Edition;
  now?: () => Date;
}> = async (app, opts) => {
  const now = opts.now ?? (() => new Date());
  const db = opts.systemDb;
  const sessionOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.apiToken) {
      return sendProblem(reply, 403, TOKEN_SCOPE_MESSAGE, ProblemType.tokenScope);
    }
    // A support session is no account: it can't connect apps (ADR-179).
    if (request.user?.support) {
      return sendProblem(reply, 403, 'Support mode cannot connect apps');
    }
  };
  // Every role may connect an app: it reads only what the user can read (ADR-125, ADR-140).
  const preHandler = [requireUser(), requireRole('owner', 'admin', 'viewer'), sessionOnly];

  /** The orgs the user may grant access to: their memberships (Cloud), or the one org. */
  async function orgsOf(userId: string) {
    return db
      .selectFrom('memberships as m')
      .innerJoin('orgs as o', 'o.id', 'm.org_id')
      .select(['o.id', 'o.name'])
      .where('m.user_id', '=', userId)
      .orderBy('o.name')
      .execute();
  }

  async function check(request: FastifyRequest, params: AuthorizeParams | null) {
    const urls = oauthUrls(await publicBase(request, opts.settings));
    if (!params) {
      return {
        urls,
        result: { kind: 'fatal' as const, message: 'Each parameter may appear only once.' },
      };
    }
    return { urls, result: await checkAuthorize(db, opts.cimd, urls, params, now()) };
  }

  app.get(
    '/oauth/authorize',
    {
      preHandler,
      schema: {
        summary: "The consent page's question: the app, where it returns, and the orgs",
        tags: TAGS,
        querystring: ConsentQuery,
        response: {
          200: ConsentSchema,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      const { result } = await check(
        request,
        authorizeParams(request.query as Record<string, unknown>),
      );
      if (result.kind === 'fatal') return sendProblem(reply, 400, result.message);
      if (result.kind === 'redirect') return { kind: 'redirect' as const, redirectTo: result.to };
      const at = now();
      const target = redirectTarget(result.redirectUri);
      const orgs = await orgsOf(user.id);
      return {
        kind: 'consent' as const,
        client: {
          name: result.client.name,
          clientId: result.client.clientId,
          registration:
            result.client.kind === 'cimd' ? ('document' as const) : ('registered' as const),
          homepage: result.client.clientUri,
        },
        redirect: {
          uri: result.redirectUri,
          host: target.host,
          local: target.local,
          localOnly: result.client.redirectUris.every((u) => redirectTarget(u).local),
        },
        offline: result.offline,
        resource: result.resource,
        orgs,
        orgId: user.org.id,
        replaces:
          (await existingGrant(db, {
            userId: user.id,
            orgId: user.org.id,
            clientId: result.client.id,
            now: at,
          })) !== null,
        limitReached: (await activeGrantCount(db, user.id, at)) >= MAX_GRANTS_PER_USER,
      };
    },
  );

  app.post(
    '/oauth/authorize',
    {
      preHandler,
      schema: {
        summary: "The user's answer: a code (allow) or access_denied (deny), back to the app",
        tags: TAGS,
        body: DecisionBody,
        response: {
          200: Type.Object({ redirectTo: Type.String() }),
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      const { urls, result } = await check(request, authorizeParams(request.body.params));
      if (result.kind === 'fatal') return sendProblem(reply, 400, result.message);
      if (result.kind === 'redirect') return { redirectTo: result.to };
      const at = now();
      if (request.body.decision === 'deny') {
        return {
          redirectTo: redirectWith(
            result.redirectUri,
            {
              error: 'access_denied',
              error_description: 'The user did not allow access',
              state: result.state,
            },
            urls.issuer,
          ),
        };
      }
      const orgId = request.body.orgId ?? user.org.id;
      // Only an org the user belongs to; Community has one.
      if (!(await orgsOf(user.id)).some((o) => o.id === orgId)) {
        return sendProblem(reply, 403, "You're not a member of that organization");
      }
      const replaces = await existingGrant(db, {
        userId: user.id,
        orgId,
        clientId: result.client.id,
        now: at,
      });
      if (!replaces && (await activeGrantCount(db, user.id, at)) >= MAX_GRANTS_PER_USER) {
        return sendProblem(reply, 409, GRANT_LIMIT_MESSAGE, ProblemType.tokenLimit);
      }
      const code = await createCode(db, {
        client: result.client,
        userId: user.id,
        orgId,
        redirectUri: result.redirectUri,
        redirectGiven: result.redirectGiven,
        codeChallenge: result.codeChallenge,
        offline: result.offline,
        resource: result.resource,
        now: at,
      });
      await touchClient(db, result.client.id, at);
      request.log.info(
        { client: result.client.clientId.slice(0, 120), orgId, offline: result.offline },
        'OAuth access allowed',
      );
      return {
        redirectTo: redirectWith(result.redirectUri, { code, state: result.state }, urls.issuer),
      };
    },
  );

  app.get(
    '/oauth/grants',
    {
      preHandler,
      schema: {
        summary: 'Your connected apps (OAuth grants), in every org you belong to',
        tags: TAGS,
        response: {
          200: Type.Object({
            apps: Type.Array(ConnectedAppSchema),
            limit: Type.Integer(),
          }),
          401: ProblemSchema,
          403: ProblemSchema,
        },
      },
    },
    async (request) => ({
      apps: await listGrants(db, request.user!.id, now()),
      limit: MAX_GRANTS_PER_USER,
    }),
  );

  app.delete(
    '/oauth/grants/:id',
    {
      preHandler,
      schema: {
        summary: 'Disconnect an app: its tokens stop at the next request',
        tags: TAGS,
        params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
        response: { 204: Type.Null(), 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const done = await disconnectGrant(db, {
        userId: request.user!.id,
        id: request.params.id,
        now: now(),
      });
      if (!done) return sendProblem(reply, 404, 'Connected app not found');
      return reply.code(204).send(null);
    },
  );
};
