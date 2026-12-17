// SPDX-License-Identifier: AGPL-3.0-only
// Measurements (ADR-296), WatchLog Cloud only: staff measure one company's public address for
// a few weeks, the company gets a private report, and one person there may claim it as their
// own status page after proving the domain is theirs. Nothing is public under a company's name
// unless they claimed it and published it themselves.
//
// What the system enforces, not staff's good will:
//   - each measurement is an ordinary Uptime monitor of a system organisation (Pro, so its
//     checks stay 30 days), checked every 5 minutes by the Cloud prober under every Cloud rule;
//     it counts against no customer's plan; at most WATCHLOG_MEASUREMENTS_MAX run at once;
//   - one address per company, one measurement per registrable domain, ever; never a domain
//     whose owner used the opt-out on /uptime-checks/;
//   - WatchLog sends the contact nothing; "Mark as sent" happens once;
//   - 45 days after it was sent, an unclaimed measurement ends: its monitor, checks, report and
//     contact are deleted, the domain stays on the done list;
//   - "Stop" from either side ends it at once and puts the domain on the never-again list;
//   - the contact's details are shown only to staff and deleted when it ends or is claimed.
// Everything here is staff's, across orgs: the owner's connection (systemDb, ADR-174).
import { createHash, randomBytes } from 'node:crypto';
import { sql, type Selectable, type Transaction } from 'kysely';
import type { Database } from '../../db/index.js';
import type { DB, Measurements } from '../../db/types.js';
import { newId } from '../../lib/ids.js';
import { decryptSecret, encryptSecret } from '../../lib/secrets.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import type { EntitlementsService } from '../entitlements/service.js';
import { UPTIME_SERIES, type UptimeEngine } from '../uptime/engine.js';
import { uptimeOver } from '../uptime/history.js';
import { checkTarget, histories, insertMonitor } from '../uptime/service.js';
import { checkCloudTarget, parseTarget, TargetError, type CloudRules } from '../uptime/target.js';
import { registrableDomain } from './domains.js';

export const DAY_MS = 86_400_000;
/** An unclaimed measurement ends this many days after it was marked as sent. */
export const END_AFTER_SENT_DAYS = 45;
/** The report covers at most this many days, the last ones. */
export const REPORT_DAYS = 30;
/** Staff's table marks a measurement younger than this as "Early": a label, not a lock. */
export const EARLY_DAYS = 14;
/** How the monitor checks: every 5 minutes, 10 s to answer, down after 2 in a row, 200–399. */
export const CHECK = {
  intervalS: 300,
  timeoutS: 10,
  downAfter: 2,
  expectMin: 200,
  expectMax: 399,
} as const;
export const DEFAULT_MAX = 50;

export type MeasurementState = 'measuring' | 'sent' | 'claimed' | 'stopped' | 'ended';
export const ACTIVE: readonly MeasurementState[] = ['measuring', 'sent'];

/** A refusal in plain words, with the HTTP status the API answers it with. */
export class MeasurementError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 410 | 429 | 503,
    readonly code?: string,
    /** A plan limit's number (code 'plan-limit'). */
    readonly max?: number,
  ) {
    super(message);
    this.name = 'MeasurementError';
  }
}

/** Staff's form: the company and the address; everything else is optional. */
export interface NewMeasurement {
  company: string;
  target: string;
  promised?: number | null;
  promiseUrl?: string | null;
  contactName?: string | null;
  contactRole?: string | null;
  contactEmail?: string | null;
}

export interface MeasurementView {
  id: string;
  company: string;
  domain: string;
  target: string;
  /** The promised uptime (percent) and where they say it; null when staff gave none. */
  promised: number | null;
  promiseUrl: string | null;
  /** Staff only; null when none was given, and once it was claimed or ended. */
  contact: { name: string | null; role: string | null; email: string | null } | null;
  state: MeasurementState;
  endReason: 'unclaimed' | 'staff' | null;
  startedAt: string;
  /** When its address was changed (once, before it was sent); null while it can be. */
  addressChangedAt: string | null;
  sentAt: string | null;
  /** When an unclaimed measurement that was sent ends by itself. */
  endsAt: string | null;
  endedAt: string | null;
  days: number;
  /** Under 14 days and not sent yet: the table's "Early" label. */
  early: boolean;
  /** Checks and the share answered (percent) over the report's period; null once over. */
  checks: number | null;
  measured: number | null;
  claimedOrgId: string | null;
  createdBy: string;
}

export interface MeasurementsDeps {
  systemDb: Database;
  victoria: VictoriaQueryClient | null | undefined;
  entitlements: EntitlementsService | null;
  /** The API process's Uptime engine (wakes the prober); null in the worker. */
  engine: UptimeEngine | null;
  /** Cloud's target rules; the same ones every Cloud monitor passes at save. */
  rules: CloudRules | null;
  secretKey: Buffer;
  max?: number;
  /** The dashboard's address, for the report's link. */
  publicUrl: () => Promise<string | null>;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  now?: () => number;
}

type Row = Selectable<Measurements>;
type Tx = Transaction<DB>;

const EMAIL = /^[^\s@<>"(),;:]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,63}$/i;
/** Control, zero-width and direction characters: never in a name (status-page.ts's). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;
export const plain = (s: string) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
export const companyKey = (company: string) => plain(company).toLowerCase();

/** The report's token: 24 random bytes, 192 bits, URL-safe. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
export const newToken = (): string => randomBytes(24).toString('base64url');
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

const TXT_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** The TXT record's value: `watchlog-claim=` and 16 random characters (about 79 bits). */
export function newTxtValue(random: (n: number) => Uint8Array = randomBytes): string {
  const chars = [...random(16)].map((b) => TXT_ALPHABET[b % TXT_ALPHABET.length]).join('');
  return `watchlog-claim=${chars.match(/.{4}/g)!.join('-')}`;
}

/** The report's address on the dashboard's host (ADR-296: not the status host). */
export const reportPath = (token: string) => `/measurement/${token}`;

/** What staff's table and a claim keep: the checks, and the uptime in percent (ADR-303). */
export interface Figures {
  checks: number;
  /** The share of the checked time outside the stretches with no answer; null without checks. */
  measured: number | null;
}

const actor = {
  staff: (email: string) => `staff:${email}`.slice(0, 200),
  company: 'company',
  system: 'system',
  org: (orgId: string) => `org:${orgId}`,
};

export class MeasurementsService {
  private readonly now: () => number;
  private systemOrgId: string | null = null;

  constructor(readonly deps: MeasurementsDeps) {
    this.now = deps.now ?? Date.now;
  }

  get max(): number {
    return this.deps.max ?? DEFAULT_MAX;
  }

  // ------------------------------------------------------------------ the system org

  /** The system organisation that owns every measurement's monitor; made on first use. */
  async systemOrg(): Promise<string> {
    if (this.systemOrgId) return this.systemOrgId;
    const db = this.deps.systemDb;
    const found = await db
      .selectFrom('measurement_system')
      .select('system_org_id')
      .executeTakeFirst();
    const orgId =
      found?.system_org_id ??
      (await db.transaction().execute(async (tx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext('watchlog.measurement_system'))`.execute(
          tx,
        );
        const again = await tx
          .selectFrom('measurement_system')
          .select('system_org_id')
          .executeTakeFirst();
        if (again) return again.system_org_id;
        const id = newId();
        await tx
          .insertInto('orgs')
          .values({
            id,
            name: 'WatchLog measurements',
            slug: `watchlog-measurements-${randomBytes(3).toString('hex')}`,
            plan: 'pro',
          })
          .execute();
        await tx.insertInto('measurement_system').values({ system_org_id: id }).execute();
        return id;
      }));
    // Pro: its checks go to the 30-day tier, so a report can cover 30 days. Set by staff's
    // source, so billing never touches it and the inactivity rule (Free only) never applies.
    const ent = this.deps.entitlements;
    if (ent) {
      const e = await ent.get(orgId);
      if (!e.stored || e.plan !== 'pro') await ent.put(orgId, { plan: 'pro', source: 'staff' });
    }
    this.systemOrgId = orgId;
    return orgId;
  }

  // ------------------------------------------------------------------ staff's actions

  /** Starts a measurement: its domain, its monitor and its report's link. */
  async create(input: NewMeasurement, staff: string): Promise<MeasurementView> {
    const db = this.deps.systemDb;
    const company = plain(input.company);
    if (!company || company.length > 100) {
      throw new MeasurementError('Name the company (at most 100 characters).', 400);
    }
    // Optional: the person to write to (each part on its own), the promise and its page.
    const contactName = plain(input.contactName ?? '') || null;
    const contactRole = plain(input.contactRole ?? '') || null;
    const contactEmail = (input.contactEmail ?? '').trim().toLowerCase() || null;
    if ((contactName?.length ?? 0) > 100 || (contactRole?.length ?? 0) > 100) {
      throw new MeasurementError("The person's name and role have at most 100 characters.", 400);
    }
    if (contactEmail !== null && (!EMAIL.test(contactEmail) || contactEmail.length > 254)) {
      throw new MeasurementError("The contact's work email isn't an email address.", 400);
    }
    const promised =
      input.promised === null || input.promised === undefined ? null : Number(input.promised);
    if (promised !== null) {
      if (!Number.isFinite(promised) || promised < 90 || promised >= 100) {
        throw new MeasurementError(
          'The promised uptime is a percentage from 90 to under 100.',
          400,
        );
      }
      if (Math.round(promised * 10_000) !== promised * 10_000) {
        throw new MeasurementError('The promised uptime has at most 4 decimals.', 400);
      }
    }
    let promiseUrl: string | null = null;
    if (input.promiseUrl?.trim()) {
      try {
        const u = new URL(input.promiseUrl.trim());
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('scheme');
        if (u.username || u.password) throw new Error('credentials');
        promiseUrl = u.toString();
      } catch {
        throw new MeasurementError(
          'Where they say it: the address of the page with their promise (http or https).',
          400,
        );
      }
      if (promiseUrl.length > 2048) {
        throw new MeasurementError('The promise page’s address is too long.', 400);
      }
    }
    let parsed;
    try {
      parsed = parseTarget('http', input.target);
    } catch (err) {
      if (err instanceof TargetError) throw new MeasurementError(err.message, 400);
      throw err;
    }
    const domain = registrableDomain(parsed.host);
    if (!domain) {
      throw new MeasurementError(
        `${parsed.host} has no domain of its own: measure a company's address by its name.`,
        400,
      );
    }
    const active = await db
      .selectFrom('measurements')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('state', 'in', [...ACTIVE])
      .executeTakeFirstOrThrow();
    if (Number(active.n) >= this.max) {
      throw new MeasurementError(
        `${this.max} measurements are running, the most allowed (WATCHLOG_MEASUREMENTS_MAX). Stop one first.`,
        409,
        'measurements-full',
      );
    }
    await this.refuseDomain(db, domain);
    const sameCompany = await db
      .selectFrom('measurements')
      .select('domain')
      .where('company_key', '=', companyKey(company))
      .executeTakeFirst();
    if (sameCompany) {
      throw new MeasurementError(
        `${company} was measured before, at ${sameCompany.domain}: one address per company.`,
        409,
        'company-taken',
      );
    }
    if (!this.deps.rules) throw new MeasurementError('Uptime checks are off here.', 503);
    try {
      await checkCloudTarget(parsed, this.deps.rules);
    } catch (err) {
      if (err instanceof TargetError) throw new MeasurementError(err.message, 400, 'target');
      throw err;
    }
    const busy = await checkTarget(db, parsed.host, CHECK.intervalS, null);
    if (busy) throw new MeasurementError(busy.detail, 409, 'target-busy');

    const orgId = await this.systemOrg();
    const id = newId();
    const token = newToken();
    const at = new Date(this.now());
    let monitorId = '';
    try {
      await db.transaction().execute(async (tx) => {
        const took = await tx
          .insertInto('measurement_domains')
          .values({ domain, list: 'measuring' })
          .onConflict((oc) => oc.column('domain').doNothing())
          .returning('domain')
          .executeTakeFirst();
        if (!took) await this.refuseDomain(tx, domain);
        monitorId = await insertMonitor(tx as unknown as Database, orgId, null, {
          name: company.slice(0, 80),
          kind: 'http',
          target: parsed.target,
          host: parsed.host,
          intervalS: CHECK.intervalS,
          timeoutS: CHECK.timeoutS,
          downAfter: CHECK.downAfter,
          expectMin: CHECK.expectMin,
          expectMax: CHECK.expectMax,
          keyword: null,
          checker: 'cloud',
          checkerClusterId: null,
          checkerHost: '',
          channelIds: [],
        });
        await tx
          .insertInto('measurements')
          .values({
            id,
            company,
            company_key: companyKey(company),
            domain,
            target: parsed.target,
            host: parsed.host,
            promised: promised === null ? null : String(promised),
            promise_url: promiseUrl,
            contact_name: contactName,
            contact_role: contactRole,
            contact_email: contactEmail,
            monitor_id: monitorId,
            token_hash: hashToken(token),
            token_sealed: encryptSecret(this.deps.secretKey, token, `measurement:${id}`),
            txt_value: newTxtValue(),
            state: 'measuring',
            started_at: at,
            created_by: staff.slice(0, 200),
          })
          .execute();
        await event(
          tx,
          id,
          'created',
          actor.staff(staff),
          promised === null ? parsed.target : `${parsed.target} · ${promised}%`,
        );
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new MeasurementError(
          `${company} or ${domain} was measured before: one address per company, one measurement per domain.`,
          409,
          'company-taken',
        );
      }
      throw err;
    }
    this.deps.engine?.changed();
    this.deps.log.info({ measurement: id, domain, staff }, 'measurement started');
    return (await this.view(id))!;
  }

  /** Throws the reason a domain can't be measured, if there is one. */
  private async refuseDomain(db: Database | Tx, domain: string): Promise<void> {
    const listed = await db
      .selectFrom('measurement_domains')
      .select('list')
      .where('domain', '=', domain)
      .executeTakeFirst();
    if (listed?.list === 'never') {
      throw new MeasurementError(
        `${domain} is on the never-again list: it asked us to stop, or a measurement of it was stopped.`,
        409,
        'domain-never',
      );
    }
    if (listed) {
      throw new MeasurementError(
        `${domain} was measured already: one measurement per domain, ever.`,
        409,
        'domain-done',
      );
    }
    const optedOut = await db
      .selectFrom('uptime_blocked_hosts')
      .select('host')
      .where((eb) =>
        eb.or([
          eb('host', '=', domain),
          eb(sql<string>`right(host, ${domain.length + 1})`, '=', `.${domain}`),
        ]),
      )
      .executeTakeFirst();
    if (optedOut) {
      throw new MeasurementError(
        `The owner of ${domain} asked WatchLog not to check it (the opt-out on /uptime-checks/).`,
        409,
        'domain-opted-out',
      );
    }
  }

  /** Every measurement, newest first, with its figures while it runs. */
  async list(): Promise<MeasurementView[]> {
    const rows = await this.deps.systemDb
      .selectFrom('measurements')
      .selectAll()
      .orderBy('created_at', 'desc')
      .execute();
    const figures = await this.figuresOf(rows.filter(isActive));
    return rows.map((r) => this.toView(r, figures.get(r.id) ?? null));
  }

  async view(id: string): Promise<MeasurementView | null> {
    const row = await this.find(id);
    if (!row) return null;
    const figures = isActive(row) ? await this.figuresOf([row]) : new Map();
    return this.toView(row, figures.get(row.id) ?? null);
  }

  async find(id: string): Promise<Row | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return (
      (await this.deps.systemDb
        .selectFrom('measurements')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst()) ?? null
    );
  }

  /** "Mark as sent": once, while it measures. The 45 days start now. */
  async markSent(id: string, staff: string): Promise<MeasurementView> {
    const at = new Date(this.now());
    const done = await this.deps.systemDb.transaction().execute(async (tx) => {
      const row = await lockRow(tx, id);
      if (!row) throw new MeasurementError('No such measurement.', 404);
      if (row.state !== 'measuring') {
        throw new MeasurementError(
          row.state === 'sent'
            ? `It was marked as sent on ${row.sent_at!.toISOString().slice(0, 10)}: once only.`
            : 'It is over: nothing to send.',
          409,
          'not-measuring',
        );
      }
      await tx
        .updateTable('measurements')
        .set({ state: 'sent', sent_at: at })
        .where('id', '=', id)
        .execute();
      await event(tx, id, 'sent', actor.staff(staff), null);
      return row;
    });
    this.deps.log.info({ measurement: id, domain: done.domain, staff }, 'measurement sent');
    return (await this.view(id))!;
  }

  /** The report's link, for staff's "Copy link" and "Open report" (recorded each time). */
  async link(id: string, staff: string, why: 'copy' | 'open'): Promise<string> {
    const row = await this.find(id);
    if (!row || !isActive(row) || !row.token_sealed) {
      throw new MeasurementError('This measurement has no report any more.', 404);
    }
    const token = decryptSecret(this.deps.secretKey, row.token_sealed, `measurement:${id}`);
    const base = (await this.deps.publicUrl())?.replace(/\/+$/, '');
    if (!base) throw new MeasurementError('Set the public address (WATCHLOG_PUBLIC_URL).', 503);
    await event(
      this.deps.systemDb,
      id,
      why === 'copy' ? 'link_copied' : 'report_opened',
      actor.staff(staff),
      null,
    );
    return `${base}${reportPath(token)}`;
  }

  /**
   * Staff's "Change address" (ADR-303): once, while it isn't marked as sent, to another address
   * on the same registrable domain. Its checks so far go (its monitor is replaced by a new one)
   * and its period starts again now; the report keeps its link. Both addresses are in its log.
   */
  async changeAddress(id: string, target: string, staff: string): Promise<MeasurementView> {
    const db = this.deps.systemDb;
    const row = await this.find(id);
    if (!row) throw new MeasurementError('No such measurement.', 404);
    const refuseState = (r: Row) => {
      if (r.state !== 'measuring') {
        throw new MeasurementError(
          r.state === 'sent'
            ? "It is marked as sent: its address can't change any more."
            : 'It is over: its address stays as it was.',
          409,
          'address-locked',
        );
      }
      if (r.address_changed_at) {
        throw new MeasurementError(
          `Its address was changed once already, on ${r.address_changed_at.toISOString().slice(0, 10)}.`,
          409,
          'address-changed',
        );
      }
    };
    refuseState(row);
    let parsed;
    try {
      parsed = parseTarget('http', target);
    } catch (err) {
      if (err instanceof TargetError) throw new MeasurementError(err.message, 400);
      throw err;
    }
    if (registrableDomain(parsed.host) !== row.domain) {
      throw new MeasurementError(
        `${parsed.host} isn't on ${row.domain}: the address can change only within the same domain.`,
        400,
        'other-domain',
      );
    }
    if (parsed.target === row.target) {
      throw new MeasurementError('That is the address it checks already.', 400, 'same-address');
    }
    if (!this.deps.rules) throw new MeasurementError('Uptime checks are off here.', 503);
    try {
      await checkCloudTarget(parsed, this.deps.rules);
    } catch (err) {
      if (err instanceof TargetError) throw new MeasurementError(err.message, 400, 'target');
      throw err;
    }
    const busy = await checkTarget(db, parsed.host, CHECK.intervalS, row.monitor_id);
    if (busy) throw new MeasurementError(busy.detail, 409, 'target-busy');

    const orgId = await this.systemOrg();
    const at = new Date(this.now());
    let oldMonitor: string | null = null;
    await db.transaction().execute(async (tx) => {
      const locked = await lockRow(tx, id);
      if (!locked) throw new MeasurementError('No such measurement.', 404);
      refuseState(locked);
      oldMonitor = locked.monitor_id;
      if (locked.monitor_id) {
        await dropAlerts(tx, orgId, locked.monitor_id);
        await tx
          .deleteFrom('uptime_monitors')
          .where('id', '=', locked.monitor_id)
          .where('org_id', '=', orgId)
          .execute();
      }
      const monitorId = await insertMonitor(tx as unknown as Database, orgId, null, {
        name: locked.company.slice(0, 80),
        kind: 'http',
        target: parsed.target,
        host: parsed.host,
        intervalS: CHECK.intervalS,
        timeoutS: CHECK.timeoutS,
        downAfter: CHECK.downAfter,
        expectMin: CHECK.expectMin,
        expectMax: CHECK.expectMax,
        keyword: null,
        checker: 'cloud',
        checkerClusterId: null,
        checkerHost: '',
        channelIds: [],
      });
      await tx
        .updateTable('measurements')
        .set({
          target: parsed.target,
          host: parsed.host,
          monitor_id: monitorId,
          started_at: at,
          address_changed_at: at,
        })
        .where('id', '=', id)
        .execute();
      await event(
        tx,
        id,
        'address_changed',
        actor.staff(staff),
        `${locked.target} → ${parsed.target}`.slice(0, 500),
      );
    });
    if (oldMonitor) await this.forgetMonitor(orgId, oldMonitor);
    else this.deps.engine?.changed();
    this.deps.log.info({ measurement: id, staff }, 'measurement address changed');
    return (await this.view(id))!;
  }

  /** Staff's "Stop": it ends at once, and the domain goes on the never-again list. */
  async stopByStaff(id: string, staff: string): Promise<MeasurementView> {
    const row = await this.find(id);
    if (!row) throw new MeasurementError('No such measurement.', 404);
    const ended = await this.end(row.id, 'staff', actor.staff(staff));
    if (!ended) throw new MeasurementError('It is over already.', 409, 'not-active');
    return (await this.view(id))!;
  }

  // ------------------------------------------------------------------ the report's token

  /** The measurement a report token opens: only while it runs (measuring or sent). */
  async byToken(token: string): Promise<Row | null> {
    if (!TOKEN_RE.test(token)) return null;
    const row = await this.deps.systemDb
      .selectFrom('measurements')
      .selectAll()
      .where('token_hash', '=', hashToken(token))
      .where('state', 'in', [...ACTIVE])
      .executeTakeFirst();
    return row ?? null;
  }

  /** "Stop measuring this address", from the report, without an account. */
  async stopByCompany(token: string): Promise<boolean> {
    const row = await this.byToken(token);
    if (!row) return false;
    return this.end(row.id, 'company', actor.company);
  }

  // ------------------------------------------------------------------ the end

  /**
   * Ends a measurement that runs. `claimed`: its monitor moved to the claimer (claim.ts does
   * the move in the same transaction, through `withEnd`); otherwise its monitor and checks are
   * deleted. Either way the report, the contact and the claim's steps go. False when it was
   * over already.
   */
  async end(
    id: string,
    how: 'company' | 'staff' | 'unclaimed',
    by: string,
    nowMs = this.now(),
  ): Promise<boolean> {
    const orgId = await this.systemOrg();
    let monitorId: string | null = null;
    const ended = await this.deps.systemDb.transaction().execute(async (tx) => {
      const row = await lockRow(tx, id);
      if (!row || !isActive(row)) return false;
      monitorId = row.monitor_id;
      await closeRow(tx, row, how, by, nowMs, null, null);
      if (row.monitor_id) {
        await dropAlerts(tx, orgId, row.monitor_id);
        await tx
          .deleteFrom('uptime_monitors')
          .where('id', '=', row.monitor_id)
          .where('org_id', '=', orgId)
          .execute();
      }
      return true;
    });
    if (!ended) return false;
    if (monitorId) await this.forgetMonitor(orgId, monitorId);
    this.deps.log.info({ measurement: id, how }, 'measurement ended');
    return true;
  }

  /** After a monitor of the system org is gone: the prober's list, and its stored checks. */
  async forgetMonitor(orgId: string, monitorId: string): Promise<void> {
    this.deps.engine?.forget(monitorId);
    this.deps.engine?.changed();
    try {
      await this.deps.victoria?.deleteMatching(authorisedScope(orgId), { monitor_id: monitorId });
    } catch (err) {
      this.deps.log.warn(
        { monitorId, err: (err as Error).message.slice(0, 200) },
        'measurement: deleting its checks failed (they age out in 30 days)',
      );
    }
  }

  /**
   * The periodic rules (the worker, every 10 minutes): an unclaimed measurement ends 45 days
   * after it was sent; one whose domain used the opt-out since it started stops as if the
   * company had asked. Returns how many ended.
   */
  async runJobs(nowMs = this.now()): Promise<number> {
    const db = this.deps.systemDb;
    let n = 0;
    const due = await db
      .selectFrom('measurements')
      .select('id')
      .where('state', '=', 'sent')
      .where('sent_at', '<=', new Date(nowMs - END_AFTER_SENT_DAYS * DAY_MS))
      .execute();
    for (const r of due) if (await this.end(r.id, 'unclaimed', actor.system, nowMs)) n++;
    const optedOut = await db
      .selectFrom('measurements as m')
      .select('m.id')
      .where('m.state', 'in', [...ACTIVE])
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('uptime_blocked_hosts as b')
            .select('b.host')
            .where((eb) =>
              eb.or([
                eb('b.host', '=', eb.ref('m.domain')),
                eb(sql`right(b.host, length(m.domain) + 1)`, '=', sql`'.' || m.domain`),
              ]),
            ),
        ),
      )
      .execute();
    for (const r of optedOut) if (await this.end(r.id, 'company', 'opt-out', nowMs)) n++;
    return n;
  }

  // ------------------------------------------------------------------ figures

  /**
   * Checks of running measurements over the report's period (the last 30 days, from the start
   * when it is younger), each counted once (ADR-303): the monitor checks once per 5-minute
   * window, at a fixed phase in it, and a failed check's 30-second repeat falls in the same
   * window or the next one, which has its own check. So the windows with a sample are the
   * checks, without their repeats. Checks the prober couldn't vouch for are never stored, so
   * they don't count.
   */
  async checksOf(rows: readonly Row[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const withMonitor = rows.filter((r) => r.monitor_id);
    const vm = this.deps.victoria;
    if (!vm || !withMonitor.length) return out;
    const orgId = await this.systemOrg();
    const ids = withMonitor.map((r) => r.monitor_id!);
    const sel = `{monitor_id=~"${ids.join('|')}"}`;
    const step = CHECK.intervalS;
    // The windows end on multiples of the interval; the last one ends at or after this moment,
    // so a check made in this second counts too.
    const at = Math.ceil(this.now() / 1000 / step) * step;
    try {
      const series = await vm.query(
        authorisedScope(orgId),
        `count_over_time((max by (monitor_id) (max_over_time(${UPTIME_SERIES.up}${sel}[${step}s])))[${REPORT_DAYS}d:${step}s])`,
        at,
      );
      const c = new Map(series.map((x) => [x.labels.monitor_id ?? '', x.points[0]?.[1] ?? 0]));
      for (const r of withMonitor) out.set(r.id, Math.round(c.get(r.monitor_id!) ?? 0));
    } catch (err) {
      this.deps.log.warn({ err: (err as Error).message.slice(0, 200) }, 'measurement checks');
    }
    return out;
  }

  /**
   * The checks and the uptime of running measurements over the report's period: the same
   * figure the report, the status pages and the dashboard show (history.ts, ADR-303).
   */
  async figuresOf(rows: readonly Row[]): Promise<Map<string, Figures>> {
    const out = new Map<string, Figures>();
    const withMonitor = rows.filter((r) => r.monitor_id);
    if (!withMonitor.length) return out;
    const nowMs = this.now();
    const fromOf = (r: Row) => Math.max(r.started_at.getTime(), nowMs - REPORT_DAYS * DAY_MS);
    const [checks, hist] = await Promise.all([
      this.checksOf(withMonitor),
      histories(
        this.deps.systemDb,
        this.deps.systemDb,
        withMonitor.map((r) => ({ id: r.monitor_id!, checker: 'cloud', created_at: r.started_at })),
        Math.min(...withMonitor.map(fromOf)),
        nowMs,
      ),
    ]);
    for (const r of withMonitor) {
      const n = checks.get(r.id) ?? 0;
      const h = hist.get(r.monitor_id!);
      const u = h && n ? uptimeOver(h, fromOf(r), nowMs).uptime : null;
      out.set(r.id, { checks: n, measured: u === null ? null : 100 * u });
    }
    return out;
  }

  toView(r: Row, f: Figures | null): MeasurementView {
    const nowMs = this.now();
    const active = isActive(r);
    const days = active
      ? Math.max(0, Math.floor((nowMs - r.started_at.getTime()) / DAY_MS))
      : (r.final_days ?? 0);
    return {
      id: r.id,
      company: r.company,
      domain: r.domain,
      target: r.target,
      promised: r.promised === null ? null : Number(r.promised),
      promiseUrl: r.promise_url,
      contact:
        r.contact_name || r.contact_role || r.contact_email
          ? { name: r.contact_name, role: r.contact_role, email: r.contact_email }
          : null,
      state: r.state as MeasurementState,
      endReason: (r.end_reason as MeasurementView['endReason']) ?? null,
      startedAt: r.started_at.toISOString(),
      addressChangedAt: r.address_changed_at?.toISOString() ?? null,
      sentAt: r.sent_at?.toISOString() ?? null,
      endsAt:
        active && r.sent_at
          ? new Date(r.sent_at.getTime() + END_AFTER_SENT_DAYS * DAY_MS).toISOString()
          : null,
      endedAt: r.ended_at?.toISOString() ?? null,
      days,
      early: r.state === 'measuring' && days < EARLY_DAYS,
      checks: active ? (f?.checks ?? 0) : r.state === 'claimed' ? r.final_checks : null,
      measured: active
        ? (f?.measured ?? null)
        : r.state === 'claimed' && r.final_measured !== null
          ? Number(r.final_measured)
          : null,
      claimedOrgId: r.claimed_org_id,
      createdBy: r.created_by,
    };
  }
}

export const isActive = (r: Pick<Row, 'state'>) => (ACTIVE as readonly string[]).includes(r.state);

async function lockRow(tx: Tx, id: string): Promise<Row | null> {
  const row = await tx
    .selectFrom('measurements')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  return row ?? null;
}

/**
 * Closes a running measurement's row in the caller's transaction: its state, the report's
 * token, the contact and the claim's steps gone, the domain on its list.
 */
export async function closeRow(
  tx: Tx,
  row: Row,
  how: 'company' | 'staff' | 'unclaimed' | 'claimed',
  by: string,
  nowMs: number,
  claimedOrgId: string | null,
  final: { checks: number; measured: number | null } | null,
): Promise<void> {
  const at = new Date(nowMs);
  const state: MeasurementState =
    how === 'claimed' ? 'claimed' : how === 'company' ? 'stopped' : 'ended';
  await tx
    .updateTable('measurements')
    .set({
      state,
      end_reason: state === 'ended' ? how : null,
      ended_at: at,
      final_days: Math.max(0, Math.floor((nowMs - row.started_at.getTime()) / DAY_MS)),
      token_hash: null,
      token_sealed: null,
      contact_name: null,
      contact_role: null,
      contact_email: null,
      monitor_id: null,
      claimed_org_id: claimedOrgId,
      final_checks: final?.checks ?? null,
      final_measured: final?.measured === null || !final ? null : final.measured.toFixed(4),
    })
    .where('id', '=', row.id)
    .execute();
  await tx
    .updateTable('measurement_domains')
    .set({ list: how === 'company' || how === 'staff' ? 'never' : 'done', updated_at: at })
    .where('domain', '=', row.domain)
    .execute();
  await tx.deleteFrom('measurement_claim_steps').where('measurement_id', '=', row.id).execute();
  await event(tx, row.id, how === 'claimed' ? 'claimed' : `ended_${how}`, by, null);
}

/**
 * The system org's alerts about a measurement's monitor: they name the company's address, so
 * they go with the measurement (their activity and notifications cascade).
 */
export async function dropAlerts(tx: Tx, orgId: string, monitorId: string): Promise<void> {
  await tx
    .deleteFrom('alert_states')
    .where('org_id', '=', orgId)
    .where(sql<string>`labels->>'monitor_id'`, '=', monitorId)
    .execute();
}

export async function event(
  db: Database | Tx,
  measurementId: string,
  action: string,
  by: string,
  detail: string | null,
): Promise<void> {
  await db
    .insertInto('measurement_events')
    .values({
      id: newId(),
      measurement_id: measurementId,
      action,
      actor: by,
      detail: detail?.slice(0, 500) ?? null,
    })
    .execute();
}

export { actor as measurementActor };
