// SPDX-License-Identifier: AGPL-3.0-only
// The org's privacy choices (ADR-251). Today one: whether the agents send the busiest Nginx
// client addresses as they are ('on', the default), shortened to their network ('shorten':
// /24 for IPv4, /48 for IPv6) or not at all ('off'). It's the customer's choice, so it is per
// org and can be changed in Cloud too. The agents read it from the heartbeat's answer; every
// agent sends one every 15 s, so the value is cached in this process for a minute per org,
// and a change made through this process is seen at once.
import type { Database } from '../../db/index.js';

export const NGINX_CLIENT_ADDRESSES = ['on', 'shorten', 'off'] as const;
export type NginxClientAddresses = (typeof NGINX_CLIENT_ADDRESSES)[number];

/** How long a value read for the heartbeat is kept before it is read again. */
export const PRIVACY_CACHE_MS = 60_000;

const known = (v: string | undefined): NginxClientAddresses =>
  (NGINX_CLIENT_ADDRESSES as readonly string[]).includes(v ?? '')
    ? (v as NginxClientAddresses)
    : 'on';

export class PrivacySettings {
  private readonly cache = new Map<string, { value: NginxClientAddresses; at: number }>();

  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  /** The org's setting, read from its row (the caller runs inside that org's scope). */
  async nginxClientAddresses(orgId: string): Promise<NginxClientAddresses> {
    const row = await this.db
      .selectFrom('orgs')
      .select('nginx_client_addresses')
      .where('id', '=', orgId)
      .executeTakeFirst();
    const value = known(row?.nginx_client_addresses);
    this.cache.set(orgId, { value, at: this.now() });
    return value;
  }

  /** The same, from the minute-long cache when it holds the org (the heartbeat's path). */
  async cachedNginxClientAddresses(orgId: string): Promise<NginxClientAddresses> {
    const hit = this.cache.get(orgId);
    if (hit && this.now() - hit.at < PRIVACY_CACHE_MS) return hit.value;
    return this.nginxClientAddresses(orgId);
  }

  async setNginxClientAddresses(orgId: string, value: NginxClientAddresses): Promise<void> {
    await this.db
      .updateTable('orgs')
      .set({ nginx_client_addresses: value })
      .where('id', '=', orgId)
      .execute();
    this.cache.delete(orgId);
  }
}
