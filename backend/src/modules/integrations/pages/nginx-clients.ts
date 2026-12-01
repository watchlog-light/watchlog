// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's clients that are the server itself (1.6.1): loopback and the server's own addresses
// are "this server" (a health check, a local script, the agent's probe), never "one address
// sends N %".
import type { PageContext } from './types.js';

/** Loopback, in IPv4, IPv6 and IPv4-mapped IPv6. */
export const isLoopback = (a: string): boolean =>
  /^127\./.test(a) || a === '::1' || /^::ffff:127\./i.test(a) || a === 'localhost';

/** The address without a prefix length ("10.0.0.5/24" → "10.0.0.5"). */
const bare = (a: string) => a.replace(/\/\d+$/, '').toLowerCase();

/** Whether an address is this server's own: loopback, or one of its interfaces' addresses. */
export function ownAddress(own: Set<string>) {
  return (a: string): boolean => isLoopback(a) || own.has(bare(a));
}

/** The server's own addresses (servers: its interfaces as the agent reports them). */
export async function ownAddressMatcher(ctx: PageContext): Promise<(a: string) => boolean> {
  const t = ctx.row.target as { kind?: string; host?: string };
  const own = new Set<string>();
  if (t.kind === 'native' && t.host) {
    const rows = await ctx.db
      .selectFrom('host_interfaces')
      .select('addresses')
      .where('cluster_id', '=', ctx.row.cluster_id)
      .where('node', '=', t.host)
      .execute();
    for (const r of rows) for (const a of r.addresses ?? []) own.add(bare(a));
  }
  return ownAddress(own);
}
