// SPDX-License-Identifier: AGPL-3.0-only
// What people did with an alert or a rule, and who (quiet alerts): opened from a message,
// marked expected, silenced, the rule changed or turned off. Shown on the alert's page.
import type { Database } from '../../db/index.js';

export type ActivityKind =
  'opened_from_message' | 'marked_expected' | 'silence_created' | 'rule_changed' | 'rule_disabled';

export async function recordActivity(
  db: Database,
  a: {
    orgId: string;
    kind: ActivityKind;
    userId: string | null;
    alertStateId?: string | null;
    ruleId?: string | null;
    notificationId?: string | null;
    details?: Record<string, unknown>;
    at?: Date;
  },
): Promise<void> {
  await db
    .insertInto('alert_activity')
    .values({
      org_id: a.orgId,
      kind: a.kind,
      user_id: a.userId,
      alert_state_id: a.alertStateId ?? null,
      rule_id: a.ruleId ?? null,
      notification_id: a.notificationId ?? null,
      details: JSON.stringify(a.details ?? {}),
      ...(a.at ? { at: a.at } : {}),
    })
    .execute();
}
