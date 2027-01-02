// SPDX-License-Identifier: AGPL-3.0-only
// What each agent sent and what was refused, by UTC day, and when a key was last used (ADR-372),
// Cloud only: the Cloud admin's Agents and Keys pages. Counts, a status and an endpoint; never
// what was sent or an error's text. And the address each agent's last request came from, with
// its country (ADR-373): the last one only, never of a request whose key doesn't work.
//
// Not per request: this process adds up in memory and writes once a minute, one statement for
// all agents together. Whose a refused key is gets looked up in the same write, never in the
// request: a revoked key and a deleted cluster's have an owner, every other key is one row a
// day with an all-zero hash. What is remembered between two writes is capped, so a stranger
// trying keys or names costs a counter.
import { isIP } from 'node:net';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { sha256 } from '../../lib/tokens.js';
import { CLUSTER_TOKEN_PREFIX, tokenPrefix } from '../clusters/tokens.js';
import type { GateLogger } from '../entitlements/node-gate.js';
import { isMetricToken, metricTokenPrefix } from '../own-metrics/tokens.js';

export const AGENT_DAYS_EVERY_MS = 60_000;
/** An address that didn't change is written again only after this long. */
const SAME_ADDRESS_MS = 3_600_000;
/** Names one cluster may have in a day; further ones are not recorded. */
export const MAX_AGENTS_PER_CLUSTER_DAY = 10_000;
/** Refused keys (and names using them) remembered between two writes; more count as unknown. */
export const MAX_REFUSED_KEYS = 1_000;
/** Names one refused key may have in a day; further ones are counted without their name. */
export const MAX_NAMES_PER_REFUSED_KEY = 1_000;
/** The hash of the one row a day that counts requests with a key nobody has. */
export const UNKNOWN_KEY = Buffer.alloc(32);

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const VERSION = /^watchlog-(?:cluster-)?agent\/([0-9A-Za-z][0-9A-Za-z.+-]{0,63})/;

/** Who asks: an agent's own name for its machine, and its version. Collectors are not agents. */
export function agentOf(headers: Record<string, string | string[] | undefined>): {
  node: string | null;
  version: string | null;
} {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const name = one(headers['x-watchlog-agent']);
  return {
    node: AGENT_NAME.test(name) && !/^integrations(:|$)/.test(name) ? name : null,
    version: VERSION.exec(one(headers['user-agent']))?.[1] ?? null,
  };
}

interface Day {
  cluster_id: string;
  node: string;
  day: string;
  samples: number;
  ok: number | null;
  refused: number;
  refused_at: number | null;
  status: number | null;
  endpoint: string | null;
  version: string | null;
  token_id: string | null;
}
interface Refusal {
  day: string;
  hash: Buffer;
  kind: 'agent' | 'metrics';
  prefix: string;
  node: string;
  version: string | null;
  requests: number;
  at: number;
}

interface Agent {
  clusterId: string;
  tokenId: string;
  node: string | null;
  version: string | null;
  /** Where the request came from, and the country the trusted proxy names. */
  ip?: string;
  country?: string | null;
}
interface Address {
  cluster_id: string;
  node: string;
  ip: string;
  country: string | null;
  at: number;
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export class AgentDays {
  private days = new Map<string, Day>();
  private refusals = new Map<string, Refusal>();
  private unknown = new Map<
    string,
    { day: string; kind: Refusal['kind']; n: number; at: number }
  >();
  private used = new Map<string, number>();
  private addresses = new Map<string, Address>();
  /** Names seen today, per cluster and per refused key: what the caps count. */
  private today = '';
  private readonly names = new Map<string, Set<string>>();
  private writing: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly systemDb: Database,
    private readonly log: GateLogger,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), AGENT_DAYS_EVERY_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }

  /** The key was used, whatever the answer. */
  keyUsed(tokenId: string): void {
    this.used.set(tokenId, this.now());
  }

  /** A batch of the agent's was stored. */
  accepted(a: Agent, samples: number): void {
    const d = this.dayFor(a);
    if (!d) return;
    d.samples += samples;
    d.ok = this.now();
  }

  /** A request of the agent's was answered with an error. */
  refused(a: Agent, status: number, endpoint: string): void {
    const d = this.dayFor(a);
    if (!d) return;
    d.refused++;
    d.refused_at = this.now();
    d.status = status;
    d.endpoint = endpoint;
  }

  /** A request with a key that doesn't work (401). Requests without a WatchLog key don't count. */
  refusedKey(token: string, who: { node: string | null; version: string | null }): void {
    const metrics = isMetricToken(token);
    if (!metrics && !token.startsWith(CLUSTER_TOKEN_PREFIX)) return;
    const kind = metrics ? 'metrics' : 'agent';
    const at = this.now();
    const day = dayOf(at);
    const hash = sha256(token);
    const id = hash.toString('base64');
    const node = who.node && this.fits(`key:${id}`, who.node, MAX_NAMES_PER_REFUSED_KEY);
    const key = `${day}|${id}|${node || ''}`;
    const r = this.refusals.get(key);
    if (r) {
      r.requests++;
      r.at = at;
      r.version = who.version ?? r.version;
      return;
    }
    if (this.refusals.size >= MAX_REFUSED_KEYS) return this.countUnknown(day, kind, 1, at);
    this.refusals.set(key, {
      day,
      hash,
      kind,
      prefix: metrics ? metricTokenPrefix(token) : tokenPrefix(token),
      node: node || '',
      version: who.version,
      requests: 1,
      at,
    });
  }

  /** Writes what was added up since the last write; a failure keeps it for the next one. */
  async flush(): Promise<void> {
    if (this.writing) await this.writing;
    if (
      !this.days.size &&
      !this.refusals.size &&
      !this.unknown.size &&
      !this.used.size &&
      !this.addresses.size
    )
      return;
    this.writing = this.write().finally(() => (this.writing = null));
    await this.writing;
  }

  private countUnknown(day: string, kind: Refusal['kind'], n: number, at: number): void {
    const key = `${day}|${kind}`;
    const u = this.unknown.get(key);
    if (u) {
      u.n += n;
      u.at = Math.max(u.at, at);
    } else this.unknown.set(key, { day, kind, n, at });
  }

  /** The name, when it is known already or there is room for one more today. */
  private fits(of: string, name: string, max: number): string | null {
    const day = dayOf(this.now());
    if (day !== this.today) {
      this.today = day;
      this.names.clear();
    }
    let mine = this.names.get(of);
    if (!mine) this.names.set(of, (mine = new Set()));
    if (!mine.has(name)) {
      if (mine.size >= max) return null;
      mine.add(name);
    }
    return name;
  }

  private dayFor(a: Agent): Day | null {
    if (!a.node || !this.fits(a.clusterId, a.node, MAX_AGENTS_PER_CLUSTER_DAY)) return null;
    const day = dayOf(this.now());
    const key = `${day}|${a.clusterId}|${a.node}`;
    let d = this.days.get(key);
    if (!d) {
      d = {
        cluster_id: a.clusterId,
        node: a.node,
        day,
        samples: 0,
        ok: null,
        refused: 0,
        refused_at: null,
        status: null,
        endpoint: null,
        version: null,
        token_id: null,
      };
      this.days.set(key, d);
    }
    d.version = a.version ?? d.version;
    d.token_id = a.tokenId;
    if (a.ip && isIP(a.ip)) {
      this.addresses.set(`${a.clusterId}|${a.node}`, {
        cluster_id: a.clusterId,
        node: a.node,
        ip: a.ip,
        country: a.country ?? null,
        at: this.now(),
      });
    }
    return d;
  }

  private async write(): Promise<void> {
    const { days, refusals, used, unknown, addresses } = this;
    this.days = new Map();
    this.refusals = new Map();
    this.unknown = new Map();
    this.used = new Map();
    this.addresses = new Map();
    const parts: [string, () => Promise<void>, () => void][] = [
      ['days', () => this.writeDays([...days.values()]), () => this.keepDays(days)],
      [
        'refused keys',
        () => this.writeRefusals([...refusals.values()], [...unknown.values()]),
        () => {
          for (const [k, r] of refusals) {
            const mine = this.refusals.get(k);
            if (mine) mine.requests += r.requests;
            else if (this.refusals.size < MAX_REFUSED_KEYS) this.refusals.set(k, r);
            else this.countUnknown(r.day, r.kind, r.requests, r.at);
          }
          for (const u of unknown.values()) this.countUnknown(u.day, u.kind, u.n, u.at);
        },
      ],
      [
        'keys used',
        () => this.writeUsed(used),
        () => {
          for (const [id, at] of used) if (!this.used.has(id)) this.used.set(id, at);
        },
      ],
      [
        'addresses',
        () => this.writeAddresses([...addresses.values()]),
        () => {
          for (const [k, a] of addresses) if (!this.addresses.has(k)) this.addresses.set(k, a);
        },
      ],
    ];
    for (const [what, run, keep] of parts) {
      try {
        await run();
      } catch (err) {
        keep();
        this.log.warn({ err: (err as Error).message, what }, 'agent days not recorded');
      }
    }
  }

  private keepDays(days: Map<string, Day>): void {
    for (const [k, d] of days) {
      const mine = this.days.get(k);
      if (!mine) {
        this.days.set(k, d);
        continue;
      }
      mine.samples += d.samples;
      mine.refused += d.refused;
      mine.ok ??= d.ok;
      if (mine.refused_at === null) {
        mine.refused_at = d.refused_at;
        mine.status = d.status;
        mine.endpoint = d.endpoint;
      }
    }
  }

  private async writeDays(rows: Day[]): Promise<void> {
    if (!rows.length) return;
    const body = JSON.stringify(
      rows.map((r) => ({ ...r, ok: iso(r.ok), refused_at: iso(r.refused_at) })),
    );
    // Joined to the clusters: one deleted in this minute doesn't fail the others' rows, and the
    // org is the cluster's own.
    await sql`
      INSERT INTO agent_days (org_id, cluster_id, node, day, samples, last_ok_at, refused,
                              last_refused_at, last_status, last_endpoint, version, token_id)
      SELECT c.org_id, x.cluster_id, x.node, x.day, x.samples, x.ok, x.refused, x.refused_at,
             x.status, x.endpoint, x.version, x.token_id
        FROM jsonb_to_recordset(${body}::jsonb) AS x(
               cluster_id uuid, node text, day date, samples bigint, ok timestamptz,
               refused integer, refused_at timestamptz, status integer, endpoint text,
               version text, token_id uuid)
        JOIN clusters c ON c.id = x.cluster_id
       ORDER BY x.cluster_id, x.node, x.day
      ON CONFLICT (cluster_id, node, day) DO UPDATE SET
        samples = agent_days.samples + excluded.samples,
        last_ok_at = greatest(agent_days.last_ok_at, excluded.last_ok_at),
        refused = agent_days.refused + excluded.refused,
        last_refused_at = greatest(agent_days.last_refused_at, excluded.last_refused_at),
        last_status = coalesce(excluded.last_status, agent_days.last_status),
        last_endpoint = coalesce(excluded.last_endpoint, agent_days.last_endpoint),
        version = coalesce(excluded.version, agent_days.version),
        token_id = coalesce(excluded.token_id, agent_days.token_id)`.execute(this.systemDb);
  }

  private async writeAddresses(rows: Address[]): Promise<void> {
    if (!rows.length) return;
    const body = JSON.stringify(rows.map((r) => ({ ...r, at: iso(r.at) })));
    await sql`
      INSERT INTO agent_addresses AS a (org_id, cluster_id, node, ip, country, seen_at)
      SELECT c.org_id, x.cluster_id, x.node, x.ip, x.country, x.at
        FROM jsonb_to_recordset(${body}::jsonb) AS x(
               cluster_id uuid, node text, ip inet, country text, at timestamptz)
        JOIN clusters c ON c.id = x.cluster_id
       ORDER BY x.cluster_id, x.node
      ON CONFLICT (cluster_id, node) DO UPDATE
         SET ip = excluded.ip, country = excluded.country, seen_at = excluded.seen_at
       WHERE a.seen_at < excluded.seen_at
         AND (a.ip <> excluded.ip OR a.country IS DISTINCT FROM excluded.country
              OR a.seen_at < excluded.seen_at - ${SAME_ADDRESS_MS} * interval '1 millisecond')`.execute(
      this.systemDb,
    );
  }

  private async writeUsed(used: Map<string, number>): Promise<void> {
    if (!used.size) return;
    const body = JSON.stringify([...used].map(([id, at]) => ({ id, at: iso(at) })));
    await sql`
      UPDATE cluster_tokens t SET last_used_at = x.at
        FROM jsonb_to_recordset(${body}::jsonb) AS x(id uuid, at timestamptz)
       WHERE t.id = x.id AND (t.last_used_at IS NULL OR t.last_used_at < x.at)`.execute(
      this.systemDb,
    );
  }

  private async writeRefusals(
    rows: Refusal[],
    more: { day: string; kind: Refusal['kind']; n: number; at: number }[],
  ): Promise<void> {
    if (!rows.length && !more.length) return;
    const owners = rows.length ? await this.ownersOf(rows) : new Map<string, KeyOwner>();
    const out = new Map<string, RefusalRow>();
    const add = (r: RefusalRow) => {
      const key = `${r.day}|${r.token_hash}|${r.node}|${r.kind}`;
      const mine = out.get(key);
      if (!mine) return void out.set(key, r);
      mine.requests += r.requests;
      if (r.at > mine.at) mine.at = r.at;
    };
    for (const r of rows) {
      const hex = r.hash.toString('hex');
      const o = owners.get(hex);
      add({
        day: r.day,
        token_hash: o ? hex : UNKNOWN_KEY.toString('hex'),
        node: o ? r.node : '',
        kind: r.kind,
        owner_org: o?.org ?? null,
        cluster_id: o?.cluster ?? null,
        token_id: o?.token ?? null,
        prefix: o?.org ? r.prefix : null,
        version: o ? r.version : null,
        requests: r.requests,
        at: new Date(r.at).toISOString(),
      });
    }
    for (const u of more) {
      add({
        day: u.day,
        token_hash: UNKNOWN_KEY.toString('hex'),
        node: '',
        kind: u.kind,
        owner_org: null,
        cluster_id: null,
        token_id: null,
        prefix: null,
        version: null,
        requests: u.n,
        at: new Date(u.at).toISOString(),
      });
    }
    const body = JSON.stringify([...out.values()]);
    await sql`
      INSERT INTO key_refusals (day, token_hash, node, kind, owner_org, cluster_id, token_id,
                                prefix, version, requests, last_at)
      SELECT x.day, decode(x.token_hash, 'hex'), x.node, x.kind, x.owner_org, x.cluster_id,
             x.token_id, x.prefix, x.version, x.requests, x.at
        FROM jsonb_to_recordset(${body}::jsonb) AS x(
               day date, token_hash text, node text, kind text, owner_org uuid, cluster_id uuid,
               token_id uuid, prefix text, version text, requests integer, at timestamptz)
       ORDER BY x.day, x.token_hash, x.node, x.kind
      ON CONFLICT (day, token_hash, node, kind) DO UPDATE SET
        requests = key_refusals.requests + excluded.requests,
        last_at = greatest(key_refusals.last_at, excluded.last_at),
        version = coalesce(excluded.version, key_refusals.version),
        owner_org = excluded.owner_org, cluster_id = excluded.cluster_id,
        token_id = excluded.token_id, prefix = excluded.prefix`.execute(this.systemDb);
  }

  /**
   * Whose each refused key was, by its hash: a revoked key's cluster, a deleted cluster's org, or
   * a key whose organization is gone too (`org` null). A key that is in none of them is unknown.
   */
  private async ownersOf(rows: Refusal[]): Promise<Map<string, KeyOwner>> {
    const hashes = JSON.stringify([...new Set(rows.map((r) => r.hash.toString('hex')))]);
    // Metrics keys are indexed by their first characters; the hash still decides.
    const metrics = JSON.stringify([
      ...new Set(rows.filter((r) => r.kind === 'metrics').map((r) => r.prefix)),
    ]);
    const found = await sql<KeyOwner & { hash: string }>`
      SELECT encode(t.token_hash, 'hex') AS hash, t.org_id AS org, t.cluster_id AS cluster,
             t.id AS token, 1 AS rank
        FROM cluster_tokens t
       WHERE t.token_hash IN (SELECT decode(jsonb_array_elements_text(${hashes}::jsonb), 'hex'))
      UNION ALL
      SELECT encode(t.token_hash, 'hex'), t.org_id, t.cluster_id, t.id, 1
        FROM own_metric_tokens t
       WHERE t.prefix IN (SELECT jsonb_array_elements_text(${metrics}::jsonb))
      UNION ALL
      SELECT encode(r.token_hash, 'hex'), o.org_id, NULL, NULL, 2
        FROM retired_cluster_tokens r
        LEFT JOIN retired_key_owners o ON o.token_hash = r.token_hash
       WHERE r.token_hash IN (SELECT decode(jsonb_array_elements_text(${hashes}::jsonb), 'hex'))
       ORDER BY rank DESC`.execute(this.systemDb);
    return new Map(found.rows.map((r) => [r.hash, r]));
  }
}

interface KeyOwner {
  org: string | null;
  cluster: string | null;
  token: string | null;
}
interface RefusalRow {
  day: string;
  token_hash: string;
  node: string;
  kind: string;
  owner_org: string | null;
  cluster_id: string | null;
  token_id: string | null;
  prefix: string | null;
  version: string | null;
  requests: number;
  at: string;
}
