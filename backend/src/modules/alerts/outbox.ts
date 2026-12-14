// SPDX-License-Identifier: AGPL-3.0-only
// Turns the transitions of one rule and cluster in one cycle into outbox rows: one
// message per channel and transition kind, listing at most MAX_ITEMS alerts
// (ADR-074, ADR-075). Rendering for each channel happens when it is sent. An alert can name
// channels of its own (`details.channelIds`: an uptime monitor's, ADR-290); they get its
// messages besides the rule's.
import { createHash } from 'node:crypto';
import { newId } from '../../lib/ids.js';
import type { NotifyCause } from './likely-cause.js';
import {
  effectiveReminder,
  maxSeverity,
  type Episode,
  type NotifyKind,
  type Reminder,
  type Severity,
} from './state-machine.js';

export const MAX_ITEMS = 5;

export interface MessageItem {
  alertId: string;
  severity: Severity;
  labels: Record<string, string>;
  details: Record<string, unknown>;
  startedAt: string;
  firedAt: string | null;
  resolvedAt: string | null;
  /**
   * The likely cause it had when it fired (ADR-157), put on just before the message is sent:
   * "Likely cause: …" on a firing message, "Was likely: …" on the resolve.
   */
  likelyCause?: NotifyCause;
  /** One line of What changed around it when it fired (Pro, ADR-220): the email shows it. */
  whatChanged?: string;
  /** Raw IP egress and New external destination: the alert can be marked expected. */
  expectable?: boolean;
}

/** How a rule reminds (quiet alerts): every `everySeconds`, once after it, or never. */
export type ReminderPolicy = 'repeat' | 'once' | 'never';

/** What a sender needs to render a message; stored in notifications.payload. */
export interface MessagePayload {
  version: 1;
  kind: NotifyKind | 'test';
  severity: Severity;
  rule: { id: string; key: string | null; name: string; metric?: string | null };
  /** An organisation's own alert (Uptime, ADR-290): id null, name "Uptime", kind "uptime". */
  cluster: { id: string | null; name: string; kind: string };
  items: MessageItem[];
  /** All alerts of this message; items holds the first MAX_ITEMS. */
  total: number;
  at: string;
  /** The rule's effective reminders for this message (a critical one always repeats). */
  reminder?: { policy: Reminder; everySeconds: number };
  /** The one reminder of a 'once' rule: after it the alert goes quiet. */
  onlyReminder?: true;
}

/** Rules whose alerts can be marked expected from the message. */
const EXPECTABLE_RULES = new Set(['egress.raw_ip', 'egress.new_destination']);

export interface Transition {
  alertId: string;
  episode: Episode;
  notify: NotifyKind;
}

export interface OutboxRow {
  id: string;
  org_id: string;
  channel_id: string;
  rule_id: string;
  cluster_id: string | null;
  kind: NotifyKind;
  payload: MessagePayload;
  dedupe_key: string;
  alertIds: string[];
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function buildOutboxRows(
  orgId: string,
  rule: {
    id: string;
    rule_key: string | null;
    name: string;
    metric?: string | null;
    channel_ids: string[];
    reminder?: string | null;
    renotify_seconds?: number;
  },
  cluster: { id: string | null; name: string; kind: string },
  transitions: Transition[],
  now: number,
  /** The org's channels: an alert's own channels that are gone get nothing. */
  knownChannels?: Set<string>,
): OutboxRow[] {
  const channelsOf = (t: Transition): string[] => {
    const own = t.episode.details.channelIds;
    if (!Array.isArray(own) || own.length === 0) return rule.channel_ids;
    const extra = own.filter(
      (c): c is string => typeof c === 'string' && (!knownChannels || knownChannels.has(c)),
    );
    return [...new Set([...rule.channel_ids, ...extra])];
  };
  // Per kind, then per channel: the alerts each channel gets.
  const lists: { kind: NotifyKind; channelId: string; list: Transition[] }[] = [];
  const byKind = new Map<NotifyKind, Transition[]>();
  for (const t of transitions) byKind.set(t.notify, [...(byKind.get(t.notify) ?? []), t]);
  for (const [kind, all] of byKind) {
    const byChannel = new Map<string, Transition[]>();
    for (const t of all) {
      for (const c of channelsOf(t)) byChannel.set(c, [...(byChannel.get(c) ?? []), t]);
    }
    for (const [channelId, list] of byChannel) lists.push({ kind, channelId, list });
  }
  const rows: OutboxRow[] = [];
  for (const { kind, channelId, list } of lists) {
    // Critical first, then oldest first: the items worth reading come before "and N more".
    list.sort(
      (a, b) =>
        (b.episode.severity === 'critical' ? 1 : 0) - (a.episode.severity === 'critical' ? 1 : 0) ||
        a.episode.startedAt - b.episode.startedAt,
    );
    const severity = list.map((t) => t.episode.severity).reduce(maxSeverity);
    const policy = effectiveReminder(
      severity,
      (rule.reminder ?? 'repeat') as Reminder,
      (rule.renotify_seconds ?? 14400) * 1000,
    );
    const expectable = EXPECTABLE_RULES.has(rule.rule_key ?? '');
    const payload: MessagePayload = {
      version: 1,
      kind,
      severity,
      rule: { id: rule.id, key: rule.rule_key, name: rule.name, metric: rule.metric ?? null },
      cluster,
      items: list.slice(0, MAX_ITEMS).map((t) => ({
        alertId: t.alertId,
        severity: t.episode.severity,
        labels: t.episode.labels,
        details: t.episode.details,
        startedAt: iso(t.episode.startedAt)!,
        firedAt: iso(t.episode.firedAt),
        resolvedAt: iso(t.episode.resolvedAt),
        ...(expectable ? { expectable: true } : {}),
      })),
      total: list.length,
      at: iso(now)!,
      reminder: { policy: policy.policy, everySeconds: policy.everyMs / 1000 },
      ...(kind === 'renotify' && policy.policy === 'once' ? { onlyReminder: true as const } : {}),
    };
    // The same alerts at the same notification sequence never make a second message.
    const key = list
      .map((t) => `${t.alertId}:${t.episode.notifySeq}`)
      .sort()
      .join(',');
    const dedupe = `${kind}:${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
    rows.push({
      id: newId(),
      org_id: orgId,
      channel_id: channelId,
      rule_id: rule.id,
      cluster_id: cluster.id,
      kind,
      payload,
      dedupe_key: dedupe,
      alertIds: list.map((t) => t.alertId),
    });
  }
  return rows;
}
