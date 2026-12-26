// SPDX-License-Identifier: AGPL-3.0-only
// Quiet alerts in the web: the fields the API adds to alerts, the Alerts page's summary, the
// expectations with who and why, the merged Raw IP egress members, the no-channel banner's
// "Not now" (7 days, an injectable clock) and "opened from a message" (m=, once per message).
import type { Alert, EgressExpectation } from '@watchlog/api-types';
import { api } from '@/api/client';

export interface AlertMember {
  labels: Record<string, string>;
  connections?: number;
}

/** What GET /alerts adds for quiet alerts (all optional until the API serves them). */
export interface QuietFields {
  quietSince?: string | null;
  messagesSent?: number;
  messageChannels?: string[];
  expectable?: boolean;
  members?: AlertMember[];
  memberCount?: number;
  failedRuns?: number;
  lastRunAt?: string | null;
  reminder?: 'repeat' | 'once' | 'never';
  renotifySeconds?: number;
  resolvedBy?: { id: string; name: string } | null;
  resolvedReason?: 'expected' | null;
}
export type QuietAlert = Alert & QuietFields;

/** GET /alerts/summary. */
export interface AlertsSummary {
  openNow: number;
  critical: number;
  warning: number;
  quiet: number;
  messagesSent7d: number;
  channelTypes: string[];
  openedFromMessage7d: number;
  channels: number;
}

/** GET /egress/expected's item with who, why, its sources and scope. */
export type ExpectedItem = Omit<EgressExpectation, 'createdBy'> & {
  createdBy: string | { name: string } | null;
  sources?: Record<string, string>[] | null;
  scope?: { node?: string; namespace?: string } | null;
  alertStateId?: string | null;
};

export const whoMarked = (e: ExpectedItem): string | null =>
  typeof e.createdBy === 'string' ? e.createdBy : (e.createdBy?.name ?? null);

/** A member's name: its process group, service, container or workload. */
export function memberName(l: Record<string, string>): string {
  return (
    l.group ?? l.unit ?? l.compose_service ?? l.container ?? l.workload ?? Object.values(l)[0] ?? ''
  );
}

export type MemberKind = 'groups' | 'services' | 'containers' | 'workloads' | 'sources';

/** What the members are: process groups, services, containers (servers) or workloads. */
export function memberKind(members: AlertMember[]): MemberKind {
  const kinds = new Set(
    members.map(({ labels: l }): MemberKind => {
      if (l.group || l.workload_kind === 'ProcessGroup') return 'groups';
      if (l.unit || l.workload_kind === 'Service') return 'services';
      if (l.container || l.compose_service) return 'containers';
      if (l.workload) return 'workloads';
      return 'sources';
    }),
  );
  return kinds.size === 1 ? [...kinds][0]! : 'sources';
}

/** A merged alert: more than one member. */
export const isMerged = (a: QuietAlert) => (a.memberCount ?? a.members?.length ?? 0) > 1;

/** The first two members' names and how many more ("worker-1, worker-2" and 9). */
export function membersShown(a: QuietAlert): { names: string; more: number } {
  const names = (a.members ?? []).map((m) => memberName(m.labels)).filter(Boolean);
  const shown = names.slice(0, 2);
  return {
    names: shown.join(', '),
    more: Math.max(0, (a.memberCount ?? names.length) - shown.length),
  };
}

/** "Email, Telegram": channel types in the words the app uses for them. */
export function channelWords(types: string[], label: (type: string) => string): string {
  return [...new Set(types)].map(label).join(', ');
}

// ---------------------------------------------------------------- the no-channel banner

const NOT_NOW_KEY = 'watchlog.noChannelBanner.notNowUntil';
const WEEK_MS = 7 * 24 * 3600 * 1000;

/** "Not now" hides the banner for 7 days on this browser. */
export function noChannelHidden(now: number = Date.now()): boolean {
  try {
    const until = Number(localStorage.getItem(NOT_NOW_KEY) ?? 0);
    return Number.isFinite(until) && until > now;
  } catch {
    return false;
  }
}
export function hideNoChannel(now: number = Date.now()): void {
  try {
    localStorage.setItem(NOT_NOW_KEY, String(now + WEEK_MS));
  } catch {
    // Private mode: it shows again next time.
  }
}

/** The banner shows when alerts are open and the org has no channel. */
export const needsChannel = (s: AlertsSummary | null | undefined) =>
  !!s && s.channels === 0 && s.openNow > 0;

// ---------------------------------------------------------------- opened from a message

const opened = new Set<string>();

/**
 * Records that a signed-in user opened an alert from a message's link (`m=`): once per alert
 * and message in this tab; the server counts it once per user and message.
 */
export async function recordOpened(alertId: string, m: unknown): Promise<void> {
  if (typeof m !== 'string' || !/^[0-9a-f-]{8,64}$/i.test(m)) return;
  const key = `${alertId}:${m}`;
  if (opened.has(key)) return;
  opened.add(key);
  try {
    await api(`/alerts/${encodeURIComponent(alertId)}/opened`, { method: 'POST', body: { m } });
  } catch {
    // Counting is best effort: the page works without it.
  }
}

/** For tests: forget what was recorded. */
export function resetOpened(): void {
  opened.clear();
}

/** "3 Dec": the day an alert went quiet, in UTC like the messages. */
export function dayMonth(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(+d)
    ? iso
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** A member's identity in the expectations' own words (the Egress page's source). */
export function expectationSource(m: Record<string, string>): Record<string, string> {
  const s: Record<string, string> = {};
  if (m.namespace) s.namespace = m.namespace;
  if (m.node) s.host = m.node;
  if (m.workload) {
    s.workload = m.workload;
    if (m.workload_kind) s.workloadKind = m.workload_kind;
  } else if (m.group) {
    s.workload = m.group;
    s.workloadKind = 'ProcessGroup';
  } else if (m.unit) {
    s.workload = m.unit;
    s.workloadKind = 'Service';
  }
  if (m.compose_project) s.composeProject = m.compose_project;
  if (m.compose_service) s.composeService = m.compose_service;
  if (m.container) s.container = m.container;
  return s;
}
