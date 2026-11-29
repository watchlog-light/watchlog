// SPDX-License-Identifier: AGPL-3.0-only
// Nginx client addresses are kept for 24 hours (ADR-251). The agent labels each of those
// series with `hour`, the unix hour (floor(unix seconds / 3600)) as a decimal string, so the
// worker deletes, every hour, every such series whose hour isn't one of the last 25 (the
// current hour and the 24 before it). It runs across all orgs and clusters: it's a guarantee
// of the installation, not an org's action, so the selector has no cluster_id. A failed
// deletion is logged and tried again the next hour.

/** The worker's task runs this often. */
export const NGINX_CLIENTS_PURGE_EVERY_MS = 60 * 60_000;
/** Hours kept: the current one and the 24 before it. */
export const NGINX_CLIENT_HOURS_KEPT = 25;

const HOUR_MS = 3_600_000;
const NAMES = 'watchlog_nginx_client_.+|watchlog_nginx_clients_seen';

/** The selector of every client-address series older than the hours kept. */
export function nginxClientsPurgeMatcher(nowMs: number): string {
  const current = Math.floor(nowMs / HOUR_MS);
  // The next hour too: an agent whose clock runs a little ahead labels it already.
  const kept = [
    String(current + 1),
    ...Array.from({ length: NGINX_CLIENT_HOURS_KEPT }, (_, i) => String(current - i)),
  ];
  return `{__name__=~"${NAMES}",hour!="",hour!~"${kept.join('|')}"}`;
}

export interface NginxClientsPurgeDeps {
  /** The VictoriaMetrics client: both tiers when Cloud has two. */
  victoria: { deleteMatchingEverywhere(match: string): Promise<void> };
  log: { warn(obj: object, msg: string): void };
}

/** Deletes the old client-address series. Never throws: a failure waits for the next hour. */
export async function purgeNginxClients(
  deps: NginxClientsPurgeDeps,
  nowMs: number,
): Promise<boolean> {
  const match = nginxClientsPurgeMatcher(nowMs);
  try {
    await deps.victoria.deleteMatchingEverywhere(match);
    return true;
  } catch (err) {
    deps.log.warn(
      { err: (err as Error).message, match },
      'deleting old Nginx client addresses failed; trying again in an hour',
    );
    return false;
  }
}
