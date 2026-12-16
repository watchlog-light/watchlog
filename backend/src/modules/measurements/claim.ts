// SPDX-License-Identifier: AGPL-3.0-only
// Claiming a measurement (ADR-296): whoever has the report's link proves the domain is theirs,
// then signs in, and the monitor with its history moves into their org with a status page
// that stays private until they publish it. Our own measurement stops at that moment.
//   - Proof, one of: a TXT record at _watchlog.<domain> with the measurement's value, looked up
//     at public resolvers (never the server's own); or one link, valid 30 minutes, sent to an
//     address at the same registrable domain (never a public email service's, never a public
//     suffix's). Both are rate-limited.
//   - A proof is a random code bound to that one measurement, valid 24 hours, used once:
//     proving one domain gives nothing on another.
//   - The claim completes once: the measurement's row is locked and must still run.
import { Resolver } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { Edition } from '../../config.js';
import type { Database } from '../../db/index.js';
import type { DB } from '../../db/types.js';
import { newId } from '../../lib/ids.js';
import { sha256 } from '../../lib/tokens.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { measurementClaimEmail } from '../emails/account.js';
import type { EntitlementsService } from '../entitlements/service.js';
import { uptimePlan } from '../entitlements/plans.js';
import { encodeWrite, type StoredSeries } from '../own-metrics/wire.js';
import type { SettingsService } from '../settings/service.js';
import { newServiceId, RESERVED_SLUGS, slugRefusal, SERVICE_ID_RE } from '../uptime/status-page.js';
import { sendMail } from '../users/service.js';
import { emailRefusal } from './domains.js';
import { getDomainWithoutSuffix } from 'tldts';
import {
  closeRow,
  DAY_MS,
  dropAlerts,
  event,
  isActive,
  MeasurementError,
  measurementActor,
  measuredOf,
  REPORT_DAYS,
  type MeasurementsService,
} from './service.js';

export const EMAIL_LINK_MS = 30 * 60_000;
export const PROOF_MS = 24 * 3_600_000;
/** Per measurement: DNS checks an hour, links sent an hour; per address: links a day. */
export const CLAIM_LIMITS = { dnsPerHour: 30, emailsPerHour: 5, emailsPerAddressPerDay: 3 };
/** Public resolvers, each asked on its own: the server's own resolver is never asked. */
export const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'] as const;

/** A TXT name's records as each resolver answered; `answered`: at least one did. */
export interface TxtAnswer {
  records: string[];
  answered: boolean;
}
export type TxtLookup = (name: string) => Promise<TxtAnswer>;

/** Asks each public resolver; a name that doesn't exist is an answer, a timeout is not. */
export function publicTxtLookup(
  servers: readonly string[] = PUBLIC_RESOLVERS,
  timeoutMs = 3_000,
): TxtLookup {
  return async (name) => {
    const results = await Promise.all(
      servers.map(async (server) => {
        const r = new Resolver({ timeout: timeoutMs, tries: 2 });
        r.setServers([server]);
        try {
          const rows = await r.resolveTxt(name);
          return { answered: true, records: rows.map((chunks) => chunks.join('')) };
        } catch (err) {
          const code = (err as { code?: string }).code;
          const none = code === 'ENOTFOUND' || code === 'ENODATA';
          return { answered: none, records: [] as string[] };
        }
      }),
    );
    return {
      answered: results.some((x) => x.answered),
      records: [...new Set(results.flatMap((x) => x.records))],
    };
  };
}

export interface ClaimDeps {
  systemDb: Database;
  measurements: MeasurementsService;
  victoria: VictoriaQueryClient | null | undefined;
  entitlements: EntitlementsService | null;
  settings: SettingsService;
  edition: Edition;
  lookup?: TxtLookup;
  now?: () => number;
}

export interface ClaimInfo {
  domain: string;
  company: string;
  txtName: string;
  txtValue: string;
  /** Days of checks that move with it, at most 30. */
  historyDays: number;
  /** Monitors on the Free plan. */
  freeMonitors: number;
}

export type DnsResult =
  | { found: true; proof: string; checkedAt: string }
  | { found: false; why: 'missing' | 'other' | 'no-answer'; checkedAt: string };

export interface Claimer {
  userId: string;
  orgId: string;
}

export interface ClaimDone {
  monitorId: string;
  page: { slug: string; created: boolean; added: boolean };
}

type Tx = Transaction<DB>;
const EMAIL = /^[^\s@<>"(),;:]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,63}$/i;

export class ClaimService {
  private readonly now: () => number;
  private readonly lookup: TxtLookup;

  constructor(private readonly deps: ClaimDeps) {
    this.now = deps.now ?? Date.now;
    this.lookup = deps.lookup ?? publicTxtLookup();
  }

  private async row(token: string) {
    const row = await this.deps.measurements.byToken(token);
    if (!row) throw new MeasurementError('Not found', 404);
    return row;
  }

  async info(token: string): Promise<ClaimInfo> {
    const row = await this.row(token);
    const days = Math.floor((this.now() - row.started_at.getTime()) / DAY_MS);
    return {
      domain: row.domain,
      company: row.company,
      txtName: `_watchlog.${row.domain}`,
      txtValue: row.txt_value,
      historyDays: Math.min(REPORT_DAYS, Math.max(0, days)),
      freeMonitors: uptimePlan('free').monitors,
    };
  }

  private async countSteps(
    measurementId: string,
    kind: 'dns' | 'email',
    sinceMs: number,
    emailHash?: Buffer,
  ): Promise<number> {
    const r = await this.deps.systemDb
      .selectFrom('measurement_claim_steps')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('measurement_id', '=', measurementId)
      .where('kind', '=', kind)
      .where('created_at', '>=', new Date(sinceMs))
      .$if(emailHash !== undefined, (q) => q.where('email_hash', '=', emailHash!))
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /** "Check the record": the TXT record at public resolvers, said as it is. */
  async checkDns(token: string): Promise<DnsResult> {
    const row = await this.row(token);
    const t = this.now();
    if ((await this.countSteps(row.id, 'dns', t - 3_600_000)) >= CLAIM_LIMITS.dnsPerHour) {
      throw new MeasurementError(
        'Too many checks of this record in the last hour. Try again later.',
        429,
        'rate-limited',
      );
    }
    const name = `_watchlog.${row.domain}`;
    const answer = await this.lookup(name);
    const found = answer.records.some((v) => v.trim() === row.txt_value);
    const checkedAt = new Date(t).toISOString();
    return this.deps.systemDb.transaction().execute(async (tx) => {
      await tx
        .insertInto('measurement_claim_steps')
        .values({
          id: newId(),
          measurement_id: row.id,
          kind: 'dns',
          found,
          created_at: new Date(t),
        })
        .execute();
      if (found) {
        await event(tx, row.id, 'proved_dns', measurementActor.company, null);
        return { found: true as const, proof: await newProof(tx, row.id, 'dns', t), checkedAt };
      }
      const why = !answer.answered ? 'no-answer' : answer.records.length ? 'other' : 'missing';
      return { found: false as const, why, checkedAt };
    });
  }

  /** "An email at the domain": one link, 30 minutes, to an address at the same domain. */
  async sendEmail(token: string, email: string, site: string): Promise<void> {
    const row = await this.row(token);
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address) || address.length > 254) {
      throw new MeasurementError('Enter an email address.', 400, 'email');
    }
    const refused = emailRefusal(address, row.domain);
    if (refused) throw new MeasurementError(refused, 400, 'email');
    const t = this.now();
    const emailHash = sha256(`measurement-email:${address}`);
    if (
      (await this.countSteps(row.id, 'email', t - 3_600_000)) >= CLAIM_LIMITS.emailsPerHour ||
      (await this.countSteps(row.id, 'email', t - DAY_MS, emailHash)) >=
        CLAIM_LIMITS.emailsPerAddressPerDay
    ) {
      throw new MeasurementError(
        'Too many links were sent for this page. Try again later, or use the DNS record.',
        429,
        'rate-limited',
      );
    }
    const code = randomBytes(32).toString('base64url');
    await this.deps.systemDb
      .insertInto('measurement_claim_steps')
      .values({
        id: newId(),
        measurement_id: row.id,
        kind: 'email',
        email_hash: emailHash,
        code_hash: sha256(code),
        expires_at: new Date(t + EMAIL_LINK_MS),
        created_at: new Date(t),
      })
      .execute();
    const link = `${site.replace(/\/+$/, '')}/claim/${token}?code=${code}`;
    const sent = await sendMail(this.deps.settings, {
      to: address,
      spec: measurementClaimEmail({ domain: row.domain, link }),
      edition: this.deps.edition,
    });
    if (!sent) {
      throw new MeasurementError("Email can't be sent here: use the DNS record.", 503, 'no-email');
    }
    await event(this.deps.systemDb, row.id, 'email_sent', measurementActor.company, null);
  }

  /** The emailed link, opened: a proof for this measurement only. */
  async confirmEmail(token: string, code: string): Promise<string> {
    const row = await this.row(token);
    const t = this.now();
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(code)) {
      throw new MeasurementError("This link isn't valid. Send a new one.", 400, 'link-invalid');
    }
    return this.deps.systemDb.transaction().execute(async (tx) => {
      const step = await tx
        .selectFrom('measurement_claim_steps')
        .selectAll()
        .where('code_hash', '=', sha256(code))
        .where('kind', '=', 'email')
        .forUpdate()
        .executeTakeFirst();
      if (!step || step.measurement_id !== row.id) {
        throw new MeasurementError("This link isn't valid. Send a new one.", 400, 'link-invalid');
      }
      if (step.used_at) {
        throw new MeasurementError('This link was used already. Send a new one.', 410, 'link-used');
      }
      if (step.expires_at!.getTime() <= t) {
        throw new MeasurementError(
          'This link expired: links work for 30 minutes. Send a new one.',
          410,
          'link-expired',
        );
      }
      await tx
        .updateTable('measurement_claim_steps')
        .set({ used_at: new Date(t) })
        .where('id', '=', step.id)
        .execute();
      await event(tx, row.id, 'proved_email', measurementActor.company, null);
      return newProof(tx, row.id, 'email', t);
    });
  }

  /**
   * Makes it the claimer's: the monitor and its history move into their org, a private status
   * page shows it, the measurement ends as claimed. Once only, and only with a proof of this
   * measurement's domain. The claimer is an Owner or Admin with a verified email (the route).
   */
  async complete(token: string, proof: string, who: Claimer): Promise<ClaimDone> {
    const row = await this.row(token);
    const ms = this.deps.measurements;
    const sysOrg = await ms.systemOrg();
    if (who.orgId === sysOrg) throw new MeasurementError('Not found', 404);
    const t = this.now();
    const plan = this.deps.entitlements ? (await this.deps.entitlements.get(who.orgId)).plan : null;
    const figures = (await ms.figuresOf([row])).get(row.id) ?? null;
    let monitorId = '';
    const done = await this.deps.systemDb.transaction().execute(async (tx) => {
      const locked = await tx
        .selectFrom('measurements')
        .selectAll()
        .where('id', '=', row.id)
        .forUpdate()
        .executeTakeFirst();
      if (!locked || !isActive(locked) || !locked.monitor_id) {
        throw new MeasurementError('This page was claimed or ended already.', 409, 'claimed');
      }
      const step = /^[A-Za-z0-9_-]{20,100}$/.test(proof)
        ? await tx
            .selectFrom('measurement_claim_steps')
            .selectAll()
            .where('code_hash', '=', sha256(proof))
            .where('kind', '=', 'proof')
            .forUpdate()
            .executeTakeFirst()
        : undefined;
      if (!step || step.measurement_id !== locked.id || step.used_at) {
        throw new MeasurementError(
          `Prove that ${locked.domain} is yours first.`,
          403,
          'not-proved',
        );
      }
      if (step.expires_at!.getTime() <= t) {
        throw new MeasurementError(
          `Your proof for ${locked.domain} expired after 24 hours. Prove it again.`,
          403,
          'not-proved',
        );
      }
      if (plan) {
        const p = uptimePlan(plan);
        const n = await tx
          .selectFrom('uptime_monitors')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('org_id', '=', who.orgId)
          .executeTakeFirstOrThrow();
        if (Number(n.n) >= p.monitors) {
          throw new MeasurementError(
            `Your organization has ${p.monitors} monitors, the most on its plan. Remove one${plan === 'free' ? ', or upgrade to Pro for 50,' : ''} and claim this page again: the measurement keeps running meanwhile.`,
            409,
            'plan-limit',
            p.monitors,
          );
        }
      }
      monitorId = locked.monitor_id;
      await moveMonitor(tx, monitorId, sysOrg, who);
      await dropAlerts(tx, sysOrg, monitorId);
      const page = await pageFor(tx, who.orgId, locked, monitorId);
      await tx
        .updateTable('measurement_claim_steps')
        .set({ used_at: new Date(t) })
        .where('id', '=', step.id)
        .execute();
      await closeRow(
        tx,
        locked,
        'claimed',
        measurementActor.org(who.orgId),
        t,
        who.orgId,
        figures
          ? { checks: figures.checks, measured: measuredOf(figures.checks, figures.answered) }
          : null,
      );
      return { monitorId, page };
    });
    ms.deps.engine?.changed();
    await this.copyChecks(sysOrg, who.orgId, monitorId, row.started_at.getTime(), t);
    return done;
  }

  /**
   * The monitor's stored checks, from the system org's store into the claimer's (their plan's
   * tier keeps what its retention allows), then deleted from ours. Best effort: the uptime
   * figures and day bars come from PostgreSQL, which moved in the transaction.
   */
  private async copyChecks(
    from: string,
    to: string,
    monitorId: string,
    startMs: number,
    t: number,
  ) {
    const vm = this.deps.victoria;
    if (!vm) return;
    try {
      const lines = await vm.exportMatching(
        authorisedScope(from),
        { monitor_id: monitorId },
        Math.floor(startMs / 1000) - 60,
        Math.ceil(t / 1000) + 60,
      );
      const series: StoredSeries[] = [];
      for (const line of lines) {
        const x = JSON.parse(line) as {
          metric: Record<string, string>;
          values: number[];
          timestamps: number[];
        };
        const { __name__: name, ...labels } = x.metric;
        delete labels.cluster_id;
        if (!name || labels.monitor_id !== monitorId) continue;
        const samples = x.timestamps.map((at, i) => [at, x.values[i]!] as const);
        for (let i = 0; i < samples.length; i += 5_000) {
          series.push({ name, labels, samples: samples.slice(i, i + 5_000) });
        }
      }
      for (const s of series) await vm.write(authorisedScope(to), encodeWrite([s]));
      await vm.deleteMatching(authorisedScope(from), { monitor_id: monitorId });
    } catch (err) {
      this.deps.measurements.deps.log.warn(
        { monitorId, err: (err as Error).message.slice(0, 200) },
        'measurement claim: copying the checks failed (the uptime history moved)',
      );
    }
  }
}

/** A proof of one measurement's domain: random, hashed, 24 hours, once. */
async function newProof(tx: Tx, measurementId: string, method: 'dns' | 'email', t: number) {
  const code = randomBytes(32).toString('base64url');
  await tx
    .insertInto('measurement_claim_steps')
    .values({
      id: newId(),
      measurement_id: measurementId,
      kind: 'proof',
      method,
      code_hash: sha256(code),
      expires_at: new Date(t + PROOF_MS),
      created_at: new Date(t),
    })
    .execute();
  return code;
}

/** The monitor and every row of its history, into the claimer's org. */
async function moveMonitor(tx: Tx, monitorId: string, sysOrg: string, who: Claimer) {
  const moved = await tx
    .updateTable('uptime_monitors')
    .set({ org_id: who.orgId, created_by: who.userId, channel_ids: [] })
    .where('id', '=', monitorId)
    .where('org_id', '=', sysOrg)
    .executeTakeFirst();
  if (Number(moved.numUpdatedRows) !== 1) {
    throw new MeasurementError('This page was claimed or ended already.', 409, 'claimed');
  }
  for (const table of [
    'uptime_incidents',
    'uptime_gaps',
    'uptime_hours',
    'uptime_certificates',
  ] as const) {
    await tx
      .updateTable(table)
      .set({ org_id: who.orgId })
      .where('monitor_id', '=', monitorId)
      .execute();
  }
}

/** A slug from the domain: "northwind" for northwind.example, never a reserved word. */
export function slugCandidates(domain: string): string[] {
  const base = (getDomainWithoutSuffix(domain) ?? domain.split('.')[0] ?? 'status')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 33);
  const out = [base, `${base}-status`];
  return out.filter((s) => !slugRefusal(s) && !SERVICE_ID_RE.test(s));
}

/**
 * The claimer's status page: a new one, off, showing the monitor; or, when they have one that
 * is off, the monitor added to it. A page that is on is left as it is: nothing is published
 * for them.
 */
async function pageFor(
  tx: Tx,
  orgId: string,
  m: { company: string; domain: string; host: string },
  monitorId: string,
): Promise<ClaimDone['page']> {
  const page = await tx
    .selectFrom('status_pages')
    .select(['slug', 'enabled'])
    .where('org_id', '=', orgId)
    .executeTakeFirst();
  const usedIds = async () =>
    new Set(
      (
        await tx
          .selectFrom('status_page_monitors')
          .select('public_id')
          .where('org_id', '=', orgId)
          .execute()
      ).map((r) => r.public_id),
    );
  if (page) {
    if (page.enabled) return { slug: page.slug, created: false, added: false };
    const pos = await tx
      .selectFrom('status_page_monitors')
      .select((eb) => eb.fn.max('position').as('p'))
      .where('org_id', '=', orgId)
      .executeTakeFirst();
    await tx
      .insertInto('status_page_monitors')
      .values({
        org_id: orgId,
        monitor_id: monitorId,
        public_name: m.host.slice(0, 60),
        public_id: newServiceId(await usedIds()),
        position: (pos?.p ?? -1) + 1,
      })
      .execute();
    return { slug: page.slug, created: false, added: true };
  }
  const taken = new Set(
    (
      await tx
        .selectFrom('status_pages')
        .select('slug')
        .where('slug', 'in', [...slugCandidates(m.domain), 'x'])
        .execute()
    ).map((r) => r.slug),
  );
  let slug = slugCandidates(m.domain).find((s) => !taken.has(s));
  for (let i = 0; !slug && i < 20; i++) {
    const s = `status-${randomBytes(4).toString('hex')}`;
    const clash = await tx
      .selectFrom('status_pages')
      .select('slug')
      .where('slug', '=', s)
      .executeTakeFirst();
    if (!clash && !RESERVED_SLUGS.has(s)) slug = s;
  }
  if (!slug) throw new Error('measurement claim: no free status page address');
  await tx
    .insertInto('status_pages')
    .values({ org_id: orgId, slug, name: m.company.slice(0, 80), enabled: false })
    .execute();
  await tx
    .insertInto('status_page_monitors')
    .values({
      org_id: orgId,
      monitor_id: monitorId,
      public_name: m.host.slice(0, 60),
      public_id: newServiceId(await usedIds()),
      position: 0,
    })
    .execute();
  return { slug, created: true, added: true };
}
