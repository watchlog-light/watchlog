// SPDX-License-Identifier: AGPL-3.0-only
// Hourly API token upkeep in the alert-worker (ADR-125), beside alert delivery:
//   - an expired token gets its `expired` event once, and its last address is cut to the
//     network;
//   - 30 days after a token expired or was revoked, it is deleted with its history;
//   - 7 days before a token expires, its owner gets one email through the email server of
//     the email alert channels. Without one the reminder waits; a failed send is retried
//     the next hour;
//   - MCP calls older than 30 days leave the call log (ADR-127);
//   - OAuth (ADR-274): expired codes and tokens go, and so do apps that registered or were
//     fetched 30 days ago and were never used. A grant is an api_tokens row: it is marked
//     expired and deleted 30 days later like a token, but never gets the expiry email.
// Every step is idempotent and safe with several workers.
import type { Database } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import { deliver, render } from '../../lib/mail.js';
import { tokenExpiryEmail } from '../emails/notices.js';
import type { Edition } from '../../config.js';
import { transport } from '../alerts/channels.js';
import { deleteOldMcpCalls } from '../mcp/calls.js';
import { pruneUnusedClients } from '../oauth/clients.js';
import { deleteOldOAuthRows } from '../oauth/grants.js';
import type { AlertingSettings } from '../settings/service.js';
import { DEAD_TOKEN_KEPT_MS, EXPIRES_SOON_MS, shortIp } from './tokens.js';

export const TOKEN_JOBS_EVERY_MS = 3_600_000;

export interface TokenJobLogger {
  debug(obj: object, msg: string): void;
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface TokenJobDeps {
  db: Database;
  /** The email server and the public address, as alert messages use them. */
  settings: () => Promise<Pick<AlertingSettings, 'smtp' | 'publicUrl'>>;
  log: TokenJobLogger;
  /** The email's footer names Cloud only in Cloud. */
  edition?: Edition;
}

export interface TokenJobReport {
  expired: number;
  deleted: number;
  reminded: number;
  failed: number;
  mcpCallsDeleted: number;
  oauthRowsDeleted: number;
  oauthClientsPruned: number;
}

/** Runs the steps; one that fails is logged and does not stop the others. */
export async function runApiTokenJobs(deps: TokenJobDeps, nowMs: number): Promise<TokenJobReport> {
  const now = new Date(nowMs);
  const report: TokenJobReport = {
    expired: 0,
    deleted: 0,
    reminded: 0,
    failed: 0,
    mcpCallsDeleted: 0,
    oauthRowsDeleted: 0,
    oauthClientsPruned: 0,
  };
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      deps.log.warn({ step: name, err: (err as Error).message }, 'API token upkeep failed');
    }
  };
  await step('expire', async () => {
    report.expired = await markExpiredTokens(deps.db, now);
  });
  await step('delete', async () => {
    report.deleted = await deleteOldTokens(deps.db, now);
  });
  await step('remind', async () => {
    const r = await sendExpiryReminders(deps, now);
    report.reminded = r.sent;
    report.failed = r.failed;
  });
  await step('mcp-calls', async () => {
    report.mcpCallsDeleted = await deleteOldMcpCalls(deps.db, now);
  });
  await step('oauth', async () => {
    report.oauthRowsDeleted = await deleteOldOAuthRows(deps.db, now);
    report.oauthClientsPruned = await pruneUnusedClients(deps.db, now);
  });
  if (
    report.expired ||
    report.deleted ||
    report.reminded ||
    report.failed ||
    report.mcpCallsDeleted ||
    report.oauthRowsDeleted ||
    report.oauthClientsPruned
  ) {
    deps.log.info({ ...report }, 'API token upkeep');
  }
  return report;
}

/** Records `expired` once per expired, unrevoked token and cuts its last address. */
export async function markExpiredTokens(db: Database, now: Date): Promise<number> {
  const due = await db
    .selectFrom('api_tokens as t')
    .select(['t.id', 't.expires_at'])
    .where('t.expires_at', '<=', now)
    .where('t.revoked_at', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('api_token_events as e')
            .select('e.id')
            .whereRef('e.token_id', '=', 't.id')
            .where('e.kind', '=', 'expired'),
        ),
      ),
    )
    .execute();
  let marked = 0;
  for (const t of due) {
    await db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('api_token_events')
        .values({ id: newId(), token_id: t.id, at: t.expires_at!, kind: 'expired' })
        .onConflict((oc) => oc.doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) return;
      await trx
        .updateTable('api_tokens')
        .set({ last_used_ip: shortIp('last_used_ip') })
        .where('id', '=', t.id)
        .execute();
      marked++;
    });
  }
  return marked;
}

/** Deletes tokens (and their history) 30 days after they expired or were revoked. */
export async function deleteOldTokens(db: Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - DEAD_TOKEN_KEPT_MS);
  const res = await db
    .deleteFrom('api_tokens')
    .where((eb) => eb.or([eb('revoked_at', '<', cutoff), eb('expires_at', '<', cutoff)]))
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}

/**
 * One email per token that expires within 7 days, to its owner. A token is claimed by
 * setting reminded_at first, so two workers never send the same reminder; a failed send
 * clears it again for the next run.
 */
export async function sendExpiryReminders(
  deps: TokenJobDeps,
  now: Date,
): Promise<{ sent: number; failed: number }> {
  const { db, log } = deps;
  const due = await db
    .selectFrom('api_tokens as t')
    .innerJoin('users as u', 'u.id', 't.user_id')
    .select(['t.id', 't.name', 't.prefix', 't.expires_at', 'u.email', 'u.name as user_name'])
    .where('t.kind', '=', 'pat')
    .where('t.revoked_at', 'is', null)
    .where('t.reminded_at', 'is', null)
    .where('t.expires_at', '>', now)
    .where('t.expires_at', '<=', new Date(now.getTime() + EXPIRES_SOON_MS))
    .execute();
  if (due.length === 0) return { sent: 0, failed: 0 };
  const settings = await deps.settings();
  if (!settings.smtp) {
    log.debug({ tokens: due.length }, 'API token expiry reminders wait for an email server');
    return { sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;
  for (const t of due) {
    const claimed = await db
      .updateTable('api_tokens')
      .set({ reminded_at: now })
      .where('id', '=', t.id)
      .where('reminded_at', 'is', null)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) === 0) continue;
    const email = render(
      tokenExpiryEmail({
        tokenName: t.name,
        prefix: t.prefix,
        expiresAt: t.expires_at!,
        site: settings.publicUrl,
      }),
      deps.edition ?? 'community',
    );
    try {
      await deliver(transport(settings.smtp.transport), settings.smtp, { to: t.email, email });
    } catch (err) {
      failed++;
      log.warn(
        { tokenPrefix: t.prefix, err: (err as Error).message.slice(0, 200) },
        'API token expiry reminder not sent; retrying in an hour',
      );
      await db
        .updateTable('api_tokens')
        .set({ reminded_at: null })
        .where('id', '=', t.id)
        .execute();
      continue;
    }
    sent++;
    await db
      .insertInto('api_token_events')
      .values({
        id: newId(),
        token_id: t.id,
        at: now,
        kind: 'reminder_sent',
        detail: JSON.stringify({ expiresAt: t.expires_at!.toISOString() }),
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
  return { sent, failed };
}
