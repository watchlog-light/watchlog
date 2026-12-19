// SPDX-License-Identifier: AGPL-3.0-only
// The lifecycle emails (ADR-179), a task in the alert worker, Cloud only. It lists the
// candidates across orgs on the owner's connection (systemDb) and writes each email's record
// inside its org (withOrg on the request path's pool, under Row-Level Security).
//
// Rules:
//   - from WATCHLOG_LIFECYCLE_FROM through the email server the alert channels use; without
//     either (or the public address for the links) nothing is sent;
//   - to the Owners of an org, with a verified address, whose account is under 30 days old
//     (the getting-started window), about their first org; never after an unsubscribe;
//   - the getting-started emails (ADR-311) are two personal notes: the welcome right after the
//     address is verified (the verification also runs this for that one user at once), and
//     "You haven't added anything yet" a day later only while nothing is watched (no monitor,
//     no agent ever reported); no other getting-started email but the reminder a user asks
//     for on the install page, sent about a day later only if that cluster never connected;
//   - at most one a day per user, each kind once per user (lifecycle_emails' key), claimed
//     before sending so two workers can't both send it; a failed send releases the claim;
//   - the beta-to-billing notice only when billing asked for it (beta_notices), to every
//     Owner of an org still on the beta; a service notice, so neither the daily limit nor
//     the unsubscribe applies to it;
//   - "What changed is ready" (ADR-216) only to a member who asked for it on the learning
//     page, once per cluster, when the anomaly-worker has found it ready (`ready_at`, the
//     same decision that turns the list on, ADR-217); nothing while the org is without Pro. Asked for, so neither the daily limit nor the unsubscribe applies.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { withOrg } from '../../db/org-context.js';
import { transport } from '../alerts/channels.js';
import { PLAN_DEFAULTS } from '../entitlements/plans.js';
import type { AlertingSettings } from '../settings/service.js';
import { deliver, render } from '../../lib/mail.js';
import { whatChangedReadyEmail } from '../emails/notices.js';
import type { FunnelRecorder } from '../funnel/recorder.js';
import type { EmailMarker } from '../funnel/events.js';
import { lifecycleEmail, type CardKind, type LifecycleKind } from './texts.js';
import {
  nothingYetEmail,
  reminderEmail,
  signerOf,
  welcomeStartEmail,
  type InstallKind,
} from './start-texts.js';
import { unsubscribeUrl } from './unsubscribe.js';

export const LIFECYCLE_EVERY_MS = 10 * 60_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The getting-started window: lifecycle emails go to accounts younger than this. */
export const LIFECYCLE_WINDOW_MS = 30 * DAY;

export interface LifecycleDeps {
  systemDb: Database;
  /** The request path's pool (watchlog_app in Cloud): the records are written under RLS. */
  db: Database;
  secretKey: Buffer;
  /** WATCHLOG_LIFECYCLE_FROM. */
  from?: string;
  /** Where replies go: config.lifecycleReplyTo (the support address for a no-reply sender). */
  replyTo?: string;
  settings: () => Promise<Pick<AlertingSettings, 'smtp' | 'publicUrl'>>;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  /** Uptime runs here: the getting-started emails offer a website first (ADR-311). */
  uptime?: boolean;
  /** The live demo, named in "You haven't added anything yet". */
  demoUrl?: string | null;
  /** Cloud's funnel: email_sent for each getting-started email (ADR-311). */
  funnel?: FunnelRecorder | null;
}

/** The marker each getting-started email's links carry, and email_sent's `which`. */
const MARKER: Partial<Record<LifecycleKind, EmailMarker>> = {
  welcome: 'welcome-email',
  nothing_yet: 'nothing-yet-email',
};

/** What the job knows about one Owner and their org, to pick the email due. */
export interface Candidate {
  userCreatedAt: Date;
  sentKinds: LifecycleKind[];
  sentToday: boolean;
  hasData: boolean;
  /** The org has an Uptime monitor (ADR-311: something is watched). */
  hasMonitor?: boolean;
  /** When the org's first notification went out, if one did. */
  firstAlertAt: Date | null;
  plan: string;
  nodes: number;
  nodeLimit: number | null;
}

/**
 * The email due for a candidate now, or null. In order: welcome (first 2 days), the first
 * alert (within 3 days of it), nothing watched yet after a day (first week; not after the
 * old "Need help installing?", ADR-311), near the Free node limit (one node from it), the
 * day-3 tips (days 3 to 10, with data).
 */
export function dueKind(c: Candidate, nowMs: number): LifecycleKind | null {
  if (c.sentToday) return null;
  const age = nowMs - c.userCreatedAt.getTime();
  const sent = new Set(c.sentKinds);
  const due: [LifecycleKind, boolean][] = [
    ['welcome', age < 2 * DAY],
    ['first_alert', !!c.firstAlertAt && nowMs - c.firstAlertAt.getTime() < 3 * DAY],
    [
      'nothing_yet',
      !c.hasData && !c.hasMonitor && !sent.has('no_data') && age >= DAY && age < 7 * DAY,
    ],
    [
      'near_limit',
      c.plan === 'free' && c.nodeLimit !== null && c.nodeLimit > 1 && c.nodes >= c.nodeLimit - 1,
    ],
    ['day3_tips', c.hasData && age >= 3 * DAY && age < 10 * DAY],
  ];
  for (const [kind, when] of due) if (when && !sent.has(kind)) return kind;
  return null;
}

/** "Name <a@b>" → "Name"; a bare address → "WatchLog". */
export function senderName(from: string): string {
  const m = /^\s*"?([^"<]+?)"?\s*</.exec(from);
  return m?.[1]?.trim() || 'WatchLog';
}

/** The first name; none ("Hi,") when the only name is the address's own local part. */
const firstName = (name: string, email: string) => {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return first && first !== email.slice(0, email.indexOf('@')) ? first.slice(0, 60) : '';
};

/** Claims (user, kind) inside the org; false when it was already claimed or sent. */
async function claim(db: Database, orgId: string, userId: string, kind: LifecycleKind) {
  const row = await withOrg(orgId, () =>
    db
      .insertInto('lifecycle_emails')
      .values({ org_id: orgId, user_id: userId, kind })
      .onConflict((oc) => oc.doNothing())
      .returning('kind')
      .executeTakeFirst(),
  );
  return !!row;
}

async function release(db: Database, orgId: string, userId: string, kind: LifecycleKind) {
  await withOrg(orgId, () =>
    db
      .deleteFrom('lifecycle_emails')
      .where('user_id', '=', userId)
      .where('kind', '=', kind)
      .execute(),
  );
}

/**
 * Sends the emails due; returns how many went out. With `onlyUserId` (the address was just
 * verified) only that user's getting-started email, at once.
 */
export async function sendLifecycleEmails(
  deps: LifecycleDeps,
  nowMs: number,
  onlyUserId?: string,
): Promise<number> {
  if (!deps.from) return 0;
  const settings = await deps.settings();
  if (!settings.smtp || !settings.publicUrl) return 0;
  const site = settings.publicUrl.replace(/\/+$/, '');
  const smtp = settings.smtp;
  const signature = `${senderName(deps.from)}, WatchLog`;
  const signer = signerOf(senderName(deps.from));
  const uptime = deps.uptime ?? false;
  const demoUrl = deps.demoUrl ?? null;
  const { systemDb, db, log } = deps;
  const now = new Date(nowMs);
  let sent = 0;

  const send = async (
    to: { userId: string; email: string; name: string },
    orgId: string,
    kind: LifecycleKind,
    ctx: Parameters<typeof lifecycleEmail>[1],
  ) => {
    if (!(await claim(db, orgId, to.userId, kind))) return;
    const start = { site, name: to.name, signer, uptime, demoUrl };
    const unsub = ctx.unsubscribeUrl ? { unsubscribeUrl: ctx.unsubscribeUrl } : {};
    const spec =
      kind === 'welcome'
        ? welcomeStartEmail({ ...start, ...unsub })
        : kind === 'nothing_yet'
          ? nothingYetEmail({
              ...start,
              ...unsub,
              daysAgo: Math.max(
                1,
                Math.floor((nowMs - (ctx.userCreatedAt?.getTime() ?? nowMs)) / DAY),
              ),
            })
          : lifecycleEmail(kind as CardKind, ctx);
    const email = render(spec, 'cloud');
    try {
      await deliver(transport(smtp.transport), smtp, {
        from: deps.from,
        replyTo: deps.replyTo ?? deps.from,
        to: to.email,
        email,
        ...(ctx.unsubscribeUrl ? { unsubscribeUrl: ctx.unsubscribeUrl } : {}),
      });
      sent++;
      const which = MARKER[kind];
      if (which) {
        await deps.funnel?.record({
          name: 'email_sent',
          orgId,
          userId: to.userId,
          props: { which },
          at: new Date(nowMs),
        });
      }
    } catch (err) {
      log.warn(
        { kind, userId: to.userId, err: (err as Error).message.slice(0, 200) },
        'lifecycle email not sent; retrying later',
      );
      await release(db, orgId, to.userId, kind);
    }
  };

  // ---- the getting-started emails: each Owner's first org, accounts under 30 days.
  const owners = await systemDb
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .innerJoin('orgs as o', 'o.id', 'm.org_id')
    .select([
      'u.id as user_id',
      'u.email',
      'u.name',
      'u.created_at',
      'o.id as org_id',
      'o.name as org_name',
    ])
    .where('m.role', '=', 'owner')
    .where('u.email_verified_at', 'is not', null)
    .where('u.disabled_at', 'is', null)
    .where('u.lifecycle_unsubscribed_at', 'is', null)
    .where('o.suspended_at', 'is', null)
    .where('u.created_at', '>', new Date(nowMs - LIFECYCLE_WINDOW_MS))
    .$if(!!onlyUserId, (q) => q.where('u.id', '=', onlyUserId!))
    .orderBy('u.id')
    .orderBy('m.created_at')
    .execute();
  const seen = new Set<string>();
  for (const o of owners) {
    if (seen.has(o.user_id)) continue; // the first org only
    seen.add(o.user_id);
    const [emails, clusters, alert, nodes, ent, monitor] = await Promise.all([
      systemDb
        .selectFrom('lifecycle_emails')
        .select(['kind', 'sent_at'])
        .where('user_id', '=', o.user_id)
        .execute(),
      systemDb
        .selectFrom('clusters')
        .select(['id', 'first_seen_at'])
        .where('org_id', '=', o.org_id)
        .orderBy('created_at')
        .execute(),
      systemDb
        .selectFrom('notifications')
        .select((eb) => eb.fn.min('sent_at').as('at'))
        .where('org_id', '=', o.org_id)
        .where('status', '=', 'sent')
        .executeTakeFirst(),
      systemDb
        .selectFrom('agent_instances')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('org_id', '=', o.org_id)
        .where('mode', 'in', ['node', 'docker'])
        .where('last_seen_at', '>', new Date(nowMs - DAY))
        .executeTakeFirst(),
      systemDb
        .selectFrom('entitlements')
        .select(['plan', 'nodes'])
        .where('org_id', '=', o.org_id)
        .executeTakeFirst(),
      systemDb
        .selectFrom('uptime_monitors')
        .select('id')
        .where('org_id', '=', o.org_id)
        .limit(1)
        .executeTakeFirst(),
    ]);
    const kind = dueKind(
      {
        userCreatedAt: o.created_at,
        sentKinds: emails.map((e) => e.kind as LifecycleKind),
        sentToday: emails.some((e) => nowMs - e.sent_at.getTime() < DAY),
        hasData: clusters.some((c) => c.first_seen_at !== null),
        hasMonitor: !!monitor,
        firstAlertAt: (alert?.at as Date | null | undefined) ?? null,
        plan: ent?.plan ?? 'free',
        nodes: nodes?.n ?? 0,
        nodeLimit: ent ? ent.nodes : PLAN_DEFAULTS.free.nodes,
      },
      nowMs,
    );
    if (!kind) continue;
    // Just verified: only the welcome goes at once; the rest wait for the job.
    if (onlyUserId && kind !== 'welcome') continue;
    const to = { userId: o.user_id, email: o.email, name: firstName(o.name, o.email) };
    await send(to, o.org_id, kind, {
      site,
      orgName: o.org_name,
      name: to.name,
      signature,
      unsubscribeUrl: unsubscribeUrl(site, deps.secretKey, o.user_id),
      userCreatedAt: o.created_at,
      clusterId: clusters[0]?.id ?? null,
      nodes: nodes?.n ?? 0,
      nodeLimit: ent?.nodes ?? PLAN_DEFAULTS.free.nodes ?? undefined,
    });
  }

  if (onlyUserId) return sent;

  // ---- the reminders users asked for on the install page (ADR-311): due, and only if that
  // cluster or fleet never connected; one each, claimed by setting sent_at first.
  const reminders = await systemDb
    .selectFrom('onboarding_emails as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .innerJoin('clusters as c', 'c.id', 'r.cluster_id')
    .select([
      'r.id',
      'r.org_id',
      'u.id as user_id',
      'u.email',
      'u.name',
      'c.id as cluster_id',
      'c.name as cluster_name',
      'c.kind',
      'c.first_seen_at',
    ])
    .where('r.kind', '=', 'reminder')
    .where('r.sent_at', 'is', null)
    .where('r.due_at', '<=', now)
    .where('u.disabled_at', 'is', null)
    .orderBy('r.due_at')
    .limit(200)
    .execute();
  for (const r of reminders) {
    // Connected since: nothing to remind of. The row goes; the request stays in the funnel.
    if (r.first_seen_at) {
      await withOrg(r.org_id, () =>
        db.deleteFrom('onboarding_emails').where('id', '=', r.id).execute(),
      );
      continue;
    }
    const claimed = await withOrg(r.org_id, () =>
      db
        .updateTable('onboarding_emails')
        .set({ sent_at: now })
        .where('id', '=', r.id)
        .where('sent_at', 'is', null)
        .returning('id')
        .executeTakeFirst(),
    );
    if (!claimed) continue;
    const name = firstName(r.name, r.email);
    try {
      await deliver(transport(smtp.transport), smtp, {
        from: deps.from,
        replyTo: deps.replyTo ?? deps.from,
        to: r.email,
        email: render(
          reminderEmail({
            site,
            name,
            signer,
            uptime,
            demoUrl,
            kind: (r.kind === 'kubernetes' ? 'kubernetes' : 'server') as InstallKind,
            clusterId: r.cluster_id,
            clusterName: r.cluster_name,
          }),
          'cloud',
        ),
      });
      sent++;
      await deps.funnel?.record({
        name: 'email_sent',
        orgId: r.org_id,
        userId: r.user_id,
        props: { which: 'reminder-email' },
        at: now,
      });
    } catch (err) {
      log.warn(
        { reminder: r.id, err: (err as Error).message.slice(0, 200) },
        'reminder email not sent; retrying later',
      );
      await withOrg(r.org_id, () =>
        db.updateTable('onboarding_emails').set({ sent_at: null }).where('id', '=', r.id).execute(),
      );
    }
  }

  // ---- the beta-to-billing notice: only when billing asked for it, to every Owner.
  const notices = await systemDb
    .selectFrom('beta_notices as b')
    .innerJoin('orgs as o', 'o.id', 'b.org_id')
    .innerJoin('entitlements as e', 'e.org_id', 'b.org_id')
    .innerJoin('memberships as m', 'm.org_id', 'b.org_id')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select([
      'b.org_id',
      'b.billing_starts_at',
      'o.name as org_name',
      'u.id as user_id',
      'u.email',
      'u.name',
    ])
    .where('m.role', '=', 'owner')
    .where('u.disabled_at', 'is', null)
    .where('e.source', '=', 'beta')
    .where('b.billing_starts_at', '>', now)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('lifecycle_emails as l')
            .select('l.kind')
            .whereRef('l.user_id', '=', 'u.id')
            .where('l.kind', '=', 'beta_notice'),
        ),
      ),
    )
    .execute();
  for (const n of notices) {
    const to = { userId: n.user_id, email: n.email, name: firstName(n.name, n.email) };
    await send(to, n.org_id, 'beta_notice', {
      site,
      orgName: n.org_name,
      name: to.name,
      signature,
      billingStartsAt: n.billing_starts_at,
    });
  }

  // ---- "What changed is ready": to the members who asked, for clusters that just finished.
  const ready = await systemDb
    .selectFrom('anomaly_ready_emails as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .innerJoin('clusters as c', 'c.id', 'r.cluster_id')
    .innerJoin('orgs as o', 'o.id', 'r.org_id')
    .innerJoin('entitlements as e', 'e.org_id', 'r.org_id')
    .innerJoin('memberships as m', (j) =>
      j.onRef('m.org_id', '=', 'r.org_id').onRef('m.user_id', '=', 'r.user_id'),
    )
    .innerJoin('anomaly_learning as l', 'l.cluster_id', 'r.cluster_id')
    .select([
      'r.org_id',
      'r.cluster_id',
      'c.name as cluster_name',
      'c.kind as cluster_kind',
      'u.id as user_id',
      'u.email',
      'u.name',
    ])
    .where('r.sent_at', 'is', null)
    // Nothing if the org left Pro meanwhile; a return to Pro within 30 days resumes (ADR-204).
    .where('e.pro_features', '=', true)
    .where('u.disabled_at', 'is', null)
    .where('u.email_verified_at', 'is not', null)
    .where('o.suspended_at', 'is', null)
    .where('o.deletion_requested_at', 'is', null)
    // The worker found the cluster ready (every hour of the week learned): the same decision
    // that turns its list on. A cluster that never sent data has nothing to announce.
    .where('l.first_seen', 'is not', null)
    .where('l.ready_at', 'is not', null)
    .where('l.ready_at', '<=', now)
    .orderBy('r.created_at')
    .execute();
  for (const r of ready) {
    const claimed = await withOrg(r.org_id, () =>
      db
        .updateTable('anomaly_ready_emails')
        .set({ sent_at: now })
        .where('cluster_id', '=', r.cluster_id)
        .where('user_id', '=', r.user_id)
        .where('sent_at', 'is', null)
        .returning('user_id')
        .executeTakeFirst(),
    );
    if (!claimed) continue;
    const email = render(
      whatChangedReadyEmail({
        site,
        cluster: { id: r.cluster_id, name: r.cluster_name, kind: r.cluster_kind },
        signature,
      }),
      'cloud',
    );
    try {
      await deliver(transport(smtp.transport), smtp, {
        from: deps.from,
        replyTo: deps.replyTo ?? deps.from,
        to: r.email,
        email,
      });
      sent++;
    } catch (err) {
      log.warn(
        {
          kind: 'what_changed_ready',
          userId: r.user_id,
          err: (err as Error).message.slice(0, 200),
        },
        'lifecycle email not sent; retrying later',
      );
      await withOrg(r.org_id, () =>
        db
          .updateTable('anomaly_ready_emails')
          .set({ sent_at: null })
          .where('cluster_id', '=', r.cluster_id)
          .where('user_id', '=', r.user_id)
          .execute(),
      );
    }
  }

  if (sent) log.info({ sent }, 'lifecycle emails sent');
  return sent;
}
