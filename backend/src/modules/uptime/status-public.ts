// SPDX-License-Identifier: AGPL-3.0-only
// The status host (ADR-290, slice 3): `<status host>/<slug>`, `/<slug>/status.json`,
// `/<slug>/logo`, and WatchLog's own page at `/`; each shown service at `/<slug>/<id>`, and the
// root page's at `/<id>` (ADR-291). WatchLog Cloud only, and only on the host named by
// WATCHLOG_STATUS_URL:
//   - the routes carry a Host constraint, so on any other host (the dashboard's, the API's)
//     they don't exist and answer the app's usual 404;
//   - a guard on every request (registerStatusHostGuard, before authentication) answers 404 on
//     the status host for anything that isn't one of these routes, and drops the request's
//     cookies and Authorization header there, so no session or token is ever read for it.
// A page is found by its slug on the owner's connection (before any org is known); then only
// its public snapshot is read (status-snapshot.ts), built under that page's org. Unknown,
// switched-off, taken-down or suspended, or a service the page doesn't show: the same plain
// 404. `/<x>` is a page's slug first, then one of the root page's services: the settings keep
// the two apart (status-page.ts), and a slug never loses its address to a service.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Database } from '../../db/index.js';
import { faviconPath, renderServicePage, renderStatusPage } from './status-html.js';
import { SERVICE_ID_RE } from './status-page.js';
import {
  rangeOf,
  SLUG_RE,
  type PageRow,
  type PublicState,
  type StatusSnapshots,
} from './status-snapshot.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** A route of the status host: the only ones it answers. */
    statusPage?: boolean;
  }
}

/** The Content-Security-Policy of every status host answer: the page's own files only. */
export const STATUS_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
/** Cloudflare and nginx keep a page 30 s, and serve a stale one for a day if we fail. */
export const STATUS_CACHE = 'public, max-age=30, stale-while-revalidate=60, stale-if-error=86400';
/** Requests a minute per address that reach the backend (nginx caches and limits first). */
export const STATUS_RATE_PER_MINUTE = 600;

/** The status host's `host[:port]`, lower-case, from WATCHLOG_STATUS_URL. */
export const statusHostOf = (statusUrl: string): string => new URL(statusUrl).host.toLowerCase();

const hostOf = (raw: string | string[] | undefined) =>
  (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase() ?? '';

/** A Host constraint for find-my-way: this host only, any letter case. */
const hostConstraint = (host: string) =>
  new RegExp(`^${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

/** The status host's plain 404; a measurement's report answers the same one (ADR-296). */
export function notFound(reply: FastifyReply): FastifyReply {
  return reply
    .code(404)
    .header('content-type', 'text/plain; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('content-security-policy', STATUS_CSP)
    .header('x-content-type-options', 'nosniff')
    .send('Not found\n');
}

/**
 * The status host answers only its own routes, and never sees a credential: registered
 * before authentication (app.ts), on every request.
 */
export function registerStatusHostGuard(app: FastifyInstance, statusHost: string): void {
  app.addHook('onRequest', (request, reply, done) => {
    if (hostOf(request.headers.host) !== statusHost) return done();
    delete request.headers.cookie;
    delete request.headers.authorization;
    if (request.routeOptions.config?.statusPage !== true) {
      notFound(reply);
      return;
    }
    done();
  });
}

/** The page's files: the tokens (dark, light when the visitor asks) then its own rules. */
export function loadAssets(): { css: string; js: string; favicons: Record<PublicState, string> } {
  const read = (candidates: URL[]) => {
    const found = candidates.find((u) => existsSync(u));
    if (!found) throw new Error(`status page asset missing: ${candidates[0]!.pathname}`);
    return readFileSync(found, 'utf8');
  };
  // In the image: assets/status/ (the Dockerfile copies the tokens there); in the repository:
  // the design tokens package.
  const tokens = read([
    new URL('../../../assets/status/tokens.css', import.meta.url),
    new URL('../../../../packages/design-tokens/tokens.css', import.meta.url),
  ]);
  const own = read([new URL('../../../assets/status/status.css', import.meta.url)]);
  const js = read([new URL('../../../assets/status/status.js', import.meta.url)]);
  return { css: `${statusTokens(tokens)}\n${own}`, js, favicons: favicons(tokens) };
}

/** A dot in each state's colour, from the dark theme's tokens: the tab's icon (S3-6). */
export function favicons(tokens: string): Record<PublicState, string> {
  // Dark's rule: `:root`; it may name more selectors (ADR-326).
  const root = /(?:^|\n):root\s*[,{][^}]*/.exec(tokens)?.[0] ?? '';
  const token = (name: string) =>
    new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,8})\\s*;`).exec(root)?.[1] ?? 'currentColor';
  const dot = (fill: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="${fill}"/></svg>`;
  return {
    operational: dot(token('ok')),
    slow: dot(token('warning')),
    down: dot(token('critical')),
    unknown: dot(token('text-muted')),
  };
}

/**
 * The tokens for a page that follows the visitor's system: `:root` is dark; the light theme's
 * block (the dashboard's `[data-theme='light']`) applies under prefers-color-scheme: light. The
 * marketing site's scopes (ADR-329) are left out: no status page uses them.
 */
export function statusTokens(file: string): string {
  const tokens = file.replace(
    /(?<=\}\n)\n?(?:\/\*[^*]*\*\/\n)?\.scope-(?:dark|light) \{[^}]*\}\n/g,
    '',
  );
  // The rule may name more selectors after the first (`.scope-light`, ADR-326).
  const open = /:root\[data-theme='light'\][^{}]*\{/.exec(tokens);
  if (!open) return tokens;
  const start = open.index;
  const end = tokens.indexOf('\n}', start);
  const body = tokens.slice(start + open[0].length, end);
  return `${tokens.slice(0, start)}@media (prefers-color-scheme: light) {\n  :root {${body}\n  }\n}${tokens.slice(end + 2)}`;
}

export type StatusPublicOptions = {
  /** The owner's connection: a slug names its page before any org is known. */
  systemDb: Database;
  snapshots: StatusSnapshots;
  /** The status host (statusHostOf). */
  host: string;
  /** WATCHLOG_STATUS_ROOT_ORG: the org whose page is also at `/`. */
  rootOrg?: string;
  /** "Get your own, free": the sign-up page. */
  signupUrl: string;
};

export const statusPublicRoutes: FastifyPluginAsync<StatusPublicOptions> = async (app, opts) => {
  const { systemDb, snapshots } = opts;
  const assets = loadAssets();
  const version = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
  const cssUrl = `/status.css?v=${version(assets.css)}`;
  const jsUrl = `/status.js?v=${version(assets.js)}`;
  const route = {
    constraints: { host: hostConstraint(opts.host) },
    config: {
      statusPage: true,
      rateLimit: { max: STATUS_RATE_PER_MINUTE, timeWindow: 60_000 },
    },
    schema: { hide: true },
  } as const;

  /** A page that may be shown: on, not taken down, its org not suspended. */
  const findPage = async (by: { slug: string } | { orgId: string }): Promise<PageRow | null> => {
    if ('slug' in by && !SLUG_RE.test(by.slug)) return null;
    const row = await systemDb
      .selectFrom('status_pages as p')
      .innerJoin('orgs as o', 'o.id', 'p.org_id')
      .select([
        'p.org_id',
        'p.slug',
        'p.name',
        'p.noindex',
        'p.watchlog_line',
        'p.show_response_times',
        'p.logo_updated_at',
        'p.updated_at',
      ])
      .$if('slug' in by, (q) => q.where('p.slug', '=', (by as { slug: string }).slug))
      .$if('orgId' in by, (q) => q.where('p.org_id', '=', (by as { orgId: string }).orgId))
      .where('p.enabled', '=', true)
      .where('p.taken_down_at', 'is', null)
      .where('o.suspended_at', 'is', null)
      .executeTakeFirst();
    return row ?? null;
  };

  const common = (reply: FastifyReply, noindex: boolean) => {
    reply
      .header('cache-control', STATUS_CACHE)
      .header('content-security-policy', STATUS_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'strict-origin-when-cross-origin');
    if (noindex) reply.header('x-robots-tag', 'noindex, nofollow');
    return reply;
  };

  /** The list, at the root (`atRoot`: its services at `/<id>`) or at `/<slug>`. */
  const page = async (reply: FastifyReply, row: PageRow | null, atRoot = false) => {
    if (!row) return notFound(reply);
    const snap = await snapshots.get(row);
    const base = `/${row.slug}`;
    const html = renderStatusPage(snap, {
      css: cssUrl,
      js: jsUrl,
      json: `${base}/status.json`,
      logo: snap.logo ? `${base}/logo?v=${snap.logo}` : null,
      signup: opts.signupUrl,
      base: atRoot ? '' : base,
    });
    return common(reply, snap.noindex).type('text/html; charset=utf-8').send(html);
  };

  /** A service's page (ADR-291): only one the page shows; anything else is the plain 404. */
  const service = async (
    reply: FastifyReply,
    row: PageRow | null,
    id: string,
    range: unknown,
    atRoot: boolean,
  ) => {
    if (!row || !SERVICE_ID_RE.test(id)) return notFound(reply);
    const snap = await snapshots.service(row, id, rangeOf(range));
    if (!snap) return notFound(reply);
    const base = `/${row.slug}`;
    const html = renderServicePage(snap, {
      css: cssUrl,
      logo: snap.page.logo ? `${base}/logo?v=${snap.page.logo}` : null,
      signup: opts.signupUrl,
      back: atRoot ? '/' : base,
      self: atRoot ? `/${id}` : `${base}/${id}`,
    });
    return common(reply, snap.page.noindex).type('text/html; charset=utf-8').send(html);
  };

  const rootPage = () => (opts.rootOrg ? findPage({ orgId: opts.rootOrg }) : null);

  app.get('/', route, async (_request, reply) => page(reply, await rootPage(), true));

  // A page's slug first; otherwise, one of the root page's services.
  app.get<{ Params: { slug: string }; Querystring: { range?: unknown } }>(
    '/:slug',
    route,
    async (request, reply) => {
      const x = request.params.slug;
      const row = await findPage({ slug: x });
      if (row) return page(reply, row);
      if (!SERVICE_ID_RE.test(x)) return notFound(reply);
      return service(reply, await rootPage(), x, request.query.range, true);
    },
  );

  app.get<{ Params: { slug: string; service: string }; Querystring: { range?: unknown } }>(
    '/:slug/:service',
    route,
    async (request, reply) =>
      service(
        reply,
        await findPage({ slug: request.params.slug }),
        request.params.service,
        request.query.range,
        false,
      ),
  );

  app.get<{ Params: { slug: string } }>('/:slug/status.json', route, async (request, reply) => {
    const row = await findPage({ slug: request.params.slug });
    if (!row) return notFound(reply);
    const snap = await snapshots.get(row);
    return common(reply, snap.noindex)
      .type('application/json; charset=utf-8')
      .send(JSON.stringify(snap));
  });

  app.get<{ Params: { slug: string } }>('/:slug/logo', route, async (request, reply) => {
    const row = await findPage({ slug: request.params.slug });
    if (!row?.logo_updated_at) return notFound(reply);
    const logo = await systemDb
      .selectFrom('status_pages')
      .select('logo')
      .where('org_id', '=', row.org_id)
      .executeTakeFirst();
    if (!logo?.logo) return notFound(reply);
    // Always the server's own PNG (status-logo.ts), never what was uploaded.
    return common(reply, row.noindex)
      .header('content-disposition', 'inline; filename="logo.png"')
      .type('image/png')
      .send(logo.logo);
  });

  const file = (body: string, type: string) => async (_request: unknown, reply: FastifyReply) =>
    reply
      .header('cache-control', 'public, max-age=3600')
      .header('content-security-policy', STATUS_CSP)
      .header('x-content-type-options', 'nosniff')
      .type(type)
      .send(body);
  app.get('/status.css', route, file(assets.css, 'text/css; charset=utf-8'));
  app.get('/status.js', route, file(assets.js, 'text/javascript; charset=utf-8'));
  for (const [state, svg] of Object.entries(assets.favicons)) {
    app.get(faviconPath(state as PublicState), route, file(svg, 'image/svg+xml'));
  }
};
