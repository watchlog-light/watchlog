// SPDX-License-Identifier: AGPL-3.0-only
// Silence matchers (ADR-077): equality on rule, cluster, namespace, workload, node
// and severity, and on the one thing an alert is about (ADR-334): a certificate, job,
// container, Compose service, systemd unit, process group, application or monitor, so that
// "Snooze" hides that thing and not everything on its server. Every field that is set must
// match.
import type { Severity } from './state-machine.js';

export const SILENCE_FIELDS = [
  'rule',
  'cluster',
  'namespace',
  'workload',
  'node',
  'severity',
  'certificate',
  'job',
  'container',
  'compose_project',
  'compose_service',
  'unit',
  'group',
  'service',
  'monitor_id',
  'pvc',
  'mount',
] as const;
export type SilenceMatchers = Partial<Record<(typeof SILENCE_FIELDS)[number], string>>;

export interface ActiveSilence {
  matchers: SilenceMatchers;
  startsAt: number;
  endsAt: number;
}

/** The labels a silence sees: the alert's labels plus its rule, cluster and severity. */
export function silenceTarget(
  labels: Record<string, string>,
  ruleId: string,
  /** Null for an organisation's own alerts (Uptime, ADR-290): no cluster matcher holds them. */
  clusterId: string | null,
  severity: Severity,
): Record<string, string> {
  return { ...labels, rule: ruleId, cluster: clusterId ?? '', severity };
}

export function isSilenced(
  silences: ActiveSilence[],
  target: Record<string, string>,
  now: number,
): boolean {
  return silences.some(
    (s) =>
      s.startsAt <= now &&
      now < s.endsAt &&
      SILENCE_FIELDS.some((f) => s.matchers[f] !== undefined) &&
      SILENCE_FIELDS.every((f) => s.matchers[f] === undefined || s.matchers[f] === target[f]),
  );
}
