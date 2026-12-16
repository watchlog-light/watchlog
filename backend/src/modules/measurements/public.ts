// SPDX-License-Identifier: AGPL-3.0-only
// A measurement's private report (ADR-296), at `<dashboard>/measurement/<token>`: the web
// image's Caddy hands `/measurement/*` to the backend, so it is served on the dashboard's host,
// not the status host (that host is for pages companies publish themselves; nothing here is
// published). The token is 192 random bits; a wrong, malformed or ended one, or any other path
// under /measurement/, answers the status host's plain 404. Never indexed and never listed:
// X-Robots-Tag and the robots meta tag, Referrer-Policy no-referrer, no-store; no cookies are
// read or set (a guard drops them before authentication), no script, the status pages' strict
// policy and their per-visitor limit.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Database } from '../../db/index.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import {
  loadAssets,
  notFound,
  STATUS_CSP,
  STATUS_RATE_PER_MINUTE,
} from '../uptime/status-public.js';
import { buildReport, renderReport } from './report.js';
import { TOKEN_RE, type MeasurementsService } from './service.js';

/** Every report path starts with this; nothing else on the dashboard's host does. */
export const REPORT_PREFIX = '/measurement/';
/** Where "How WatchLog's checks work" points, and the opt-out lives. */
export const CHECKS_PAGE = 'https://watchlog.io/uptime-checks/';

const inReport = (url: string) => url === '/measurement' || url.startsWith(REPORT_PREFIX);

/**
 * A report never sees a credential: registered before authentication (app.ts), so a session
 * cookie or token sent with it is dropped first, and nothing can answer it with a cookie.
 */
export function registerReportGuard(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    if (inReport(request.url)) {
      delete request.headers.cookie;
      delete request.headers.authorization;
    }
    done();
  });
}

export interface ReportRoutesOptions extends Record<string, unknown> {
  systemDb: Database;
  victoria: VictoriaQueryClient | null | undefined;
  measurements: MeasurementsService;
  /** The checker's place, from WATCHLOG_PROBER_PLACE. */
  place: string | null;
  /** "Something here is wrong" goes here (WATCHLOG_SUPPORT_EMAIL). */
  supportEmail: string;
  now?: () => number;
}

function reportCss(): string {
  const own = new URL('../../../assets/status/measurement.css', import.meta.url);
  if (!existsSync(own)) throw new Error(`report asset missing: ${own.pathname}`);
  return `${loadAssets().css}\n${readFileSync(own, 'utf8')}`;
}

export const measurementReportRoutes: FastifyPluginAsync<ReportRoutesOptions> = async (
  app,
  opts,
) => {
  const css = reportCss();
  const cssUrl = `${REPORT_PREFIX}report.css?v=${createHash('sha256').update(css).digest('hex').slice(0, 12)}`;
  const now = opts.now ?? Date.now;
  const route = {
    config: { rateLimit: { max: STATUS_RATE_PER_MINUTE, timeWindow: 60_000 } },
    schema: { hide: true },
  } as const;
  const headers = (reply: FastifyReply) =>
    reply
      .header('cache-control', 'no-store, no-transform')
      .header('content-security-policy', STATUS_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('x-robots-tag', 'noindex, nofollow, noarchive')
      .header('referrer-policy', 'no-referrer');
  const gone = (reply: FastifyReply) =>
    notFound(
      reply.header('x-robots-tag', 'noindex, nofollow').header('referrer-policy', 'no-referrer'),
    );

  app.get(`${REPORT_PREFIX}report.css`, route, async (_request, reply) =>
    reply
      .header('cache-control', 'public, max-age=3600')
      .header('content-security-policy', STATUS_CSP)
      .header('x-content-type-options', 'nosniff')
      .type('text/css; charset=utf-8')
      .send(css),
  );

  app.get<{ Params: { token: string } }>(
    `${REPORT_PREFIX}:token`,
    route,
    async (request, reply) => {
      const { token } = request.params;
      if (!TOKEN_RE.test(token)) return gone(reply);
      const row = await opts.measurements.byToken(token);
      if (!row) return gone(reply);
      const t = now();
      const report = await buildReport(
        {
          systemDb: opts.systemDb,
          victoria: opts.victoria,
          measurements: opts.measurements,
          place: opts.place,
        },
        row,
        t,
      );
      const subject = `The measurement of ${row.domain}: something is wrong`;
      const html = renderReport(report, {
        css: cssUrl,
        claim: `/claim/${token}`,
        stop: `/claim/${token}?stop=1`,
        wrong: `mailto:${opts.supportEmail}?subject=${encodeURIComponent(subject)}`,
        checks: CHECKS_PAGE,
      });
      return headers(reply).type('text/html; charset=utf-8').send(html);
    },
  );

  // Anything else under /measurement: the same plain 404, never the dashboard's page.
  app.get('/measurement', route, async (_request, reply) => gone(reply));
  app.get(`${REPORT_PREFIX}*`, route, async (_request, reply) => gone(reply));
};
