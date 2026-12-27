// SPDX-License-Identifier: AGPL-3.0-only
// The alert state machine (ADR-076) with silences (ADR-077). Pure: the engine loads
// episodes and observations, calls step() once per fingerprint and cycle, and
// persists the result. Times are milliseconds since the epoch.

export type Severity = 'warning' | 'critical';
export type NotifyKind = 'firing' | 'resolved' | 'renotify' | 'escalated' | 'flapping';
/** A rule's reminders: every renotify interval, one reminder after it, or none. */
export type Reminder = 'repeat' | 'once' | 'never';

/** How often an alert whose current severity is critical reminds when its rule does not repeat. */
export const CRITICAL_REPEAT_MS = 4 * 3_600_000;
/**
 * A warning sends its firing message only once it has fired this long; one that resolves
 * sooner sends nothing at all. Critical alerts send at once.
 */
export const WARNING_MESSAGE_HOLD_MS = 5 * 60_000;
let warningHoldMs = WARNING_MESSAGE_HOLD_MS;
/** The hold the engine applies; the test suites turn it off unless a test is about it. */
export const warningMessageHold = (): number => warningHoldMs;
export function setWarningMessageHold(ms: number): void {
  warningHoldMs = ms;
}

/**
 * A new rule's reminders by severity: a warning reminds once after a day and goes quiet; a
 * critical one repeats every 4 hours.
 */
export function reminderDefaults(severity: string): {
  reminder: Reminder;
  renotify_seconds: number;
} {
  return severity === 'critical'
    ? { reminder: 'repeat', renotify_seconds: CRITICAL_REPEAT_MS / 1000 }
    : { reminder: 'once', renotify_seconds: 86_400 };
}

/** The reminders an alert gets now: a critical alert never goes quiet. */
export function effectiveReminder(
  severity: Severity,
  reminder: Reminder,
  renotifyMs: number,
): { policy: Reminder; everyMs: number } {
  if (severity === 'critical') {
    return {
      policy: 'repeat',
      everyMs: reminder === 'repeat' && renotifyMs > 0 ? renotifyMs : CRITICAL_REPEAT_MS,
    };
  }
  if (reminder === 'never' || renotifyMs <= 0) return { policy: 'never', everyMs: 0 };
  return { policy: reminder, everyMs: renotifyMs };
}

/** A condition that holds now for one fingerprint. Fingerprints not observed are false. */
export interface Observation {
  fingerprint: string;
  severity: Severity;
  labels: Record<string, string>;
  details: Record<string, unknown>;
  /** Since when the condition holds, when the data says (a condition's transition time). */
  since?: number;
  /**
   * When what the observation reports last changed (a destination joined a grouped alert,
   * ADR-229). With it, a repeat message goes out only when it changed since the last one.
   */
  changedAt?: number;
}

export interface Episode {
  state: 'pending' | 'firing' | 'resolved';
  severity: Severity;
  labels: Record<string, string>;
  details: Record<string, unknown>;
  startedAt: number;
  firedAt: number | null;
  resolvedAt: number | null;
  falseSince: number | null;
  falseCycles: number;
  lastNotifiedAt: number | null;
  notifiedFiring: boolean;
  silenced: boolean;
  flapping: boolean;
  notifySeq: number;
  /**
   * Quiet (firing, and done reminding): set with the one reminder of a 'once' rule, or with the
   * firing message on a 'never' rule. A quiet alert speaks again only when its severity rises,
   * and once when it resolves.
   */
  quietSince: number | null;
}

export interface StepContext {
  now: number;
  forMs: number;
  /** 0: never re-notify. */
  renotifyMs: number;
  /** The rule's reminders ('repeat' when absent). */
  reminder?: Reminder;
  /** WARNING_MESSAGE_HOLD_MS in the engine; 0 (absent) sends a warning's message at once. */
  warningHoldMs?: number;
  /** Whether an active silence matches the episode's labels and severity. */
  silenced: (labels: Record<string, string>, severity: Severity) => boolean;
  /** Episodes of this fingerprint that fired within FLAP_WINDOW_MS before now. */
  recentFirings: number;
  /**
   * The rule's rejoin window (ADR-268, "Unusual for this hour"): a condition back within this
   * long of its announced alert resolving reopens that alert with no message. 0 (absent): a
   * new alert. The engine passes the resolved episode as `prev` only within the window.
   */
  rejoinMs?: number;
}

export type StepResult =
  | { action: 'none' }
  | { action: 'delete' }
  | { action: 'insert' | 'update'; episode: Episode; notify: NotifyKind | null };

/** Consecutive false cycles before an alert resolves. */
export const RESOLVE_CYCLES = 2;
export const FLAP_WINDOW_MS = 30 * 60_000;
/** The episode that makes this many firings within the window is flapping. */
export const FLAP_FIRINGS = 3;
/** A flapping alert resolves only after its condition was false this long. */
export const FLAP_QUIET_MS = 15 * 60_000;

const RANK: Record<Severity, number> = { warning: 1, critical: 2 };

export function step(prev: Episode | null, obs: Observation | null, ctx: StepContext): StepResult {
  const { now } = ctx;
  if (!obs) {
    if (!prev) return { action: 'none' };
    if (prev.state === 'pending') return { action: 'delete' };
    if (prev.state === 'resolved') return { action: 'none' };
    const ep: Episode = {
      ...prev,
      falseCycles: prev.falseCycles + 1,
      falseSince: prev.falseSince ?? now,
    };
    const quietEnough = !ep.flapping || now - ep.falseSince! >= FLAP_QUIET_MS;
    if (ep.falseCycles < RESOLVE_CYCLES || !quietEnough) {
      return { action: 'update', episode: ep, notify: null };
    }
    ep.state = 'resolved';
    ep.resolvedAt = now;
    ep.silenced = ctx.silenced(ep.labels, ep.severity);
    // An alert that rejoined its last episode quietly (anomaly, within a day) already said it
    // resolved; it says nothing this time either.
    const notify = ep.notifiedFiring && !ep.silenced && !ep.details.rejoined ? 'resolved' : null;
    return { action: 'update', episode: notify ? notified(ep, now) : ep, notify };
  }

  if (prev && prev.state === 'resolved' && rejoins(prev, ctx)) {
    // Back within the window: the same alert, firing again without a message, and quiet (its
    // next resolve sends none either: the mark stays until then). It is open since this time,
    // not since its first (ADR-341); the first is kept in its details.
    const silencedNow = ctx.silenced(obs.labels, obs.severity);
    const episode: Episode = {
      ...prev,
      state: 'firing',
      severity: obs.severity,
      labels: obs.labels,
      details: { ...obs.details, ...rejoinMarks(prev) },
      startedAt: Math.min(now, obs.since ?? now),
      firedAt: now,
      resolvedAt: null,
      falseSince: null,
      falseCycles: 0,
      silenced: silencedNow,
      quietSince: prev.quietSince ?? now,
    };
    return { action: 'update', episode, notify: null };
  }

  const isNew = !prev || prev.state === 'resolved';
  const ep: Episode = isNew
    ? {
        state: 'pending',
        severity: obs.severity,
        labels: obs.labels,
        details: obs.details,
        startedAt: Math.min(now, obs.since ?? now),
        firedAt: null,
        resolvedAt: null,
        falseSince: null,
        falseCycles: 0,
        lastNotifiedAt: null,
        notifiedFiring: false,
        silenced: false,
        flapping: false,
        notifySeq: 0,
        quietSince: null,
      }
    : {
        ...prev!,
        labels: obs.labels,
        // A rejoined episode keeps its marks until it resolves (no resolved message then).
        details: prev!.details.rejoined ? { ...obs.details, ...rejoinMarks(prev!) } : obs.details,
        falseSince: null,
        falseCycles: 0,
        // Reopened before 1.30.2, with its first start: from here on with this one's (ADR-341).
        ...(prev!.details.rejoined && !prev!.details.firstStartedAt && obs.since !== undefined
          ? { startedAt: Math.max(prev!.startedAt, Math.min(now, obs.since)) }
          : {}),
      };
  const action = isNew ? 'insert' : 'update';
  const silenced = ctx.silenced(obs.labels, obs.severity);

  if (ep.state === 'pending') {
    ep.severity = obs.severity;
    if (now - ep.startedAt < ctx.forMs) return { action, episode: ep, notify: null };
    ep.state = 'firing';
    ep.firedAt = now;
    ep.flapping = ctx.recentFirings + 1 >= FLAP_FIRINGS;
    ep.silenced = silenced;
    if (silenced) return { action, episode: ep, notify: null };
    // A warning waits for its first message (sent from the firing branch below).
    if (ep.severity === 'warning' && (ctx.warningHoldMs ?? 0) > 0) {
      return { action, episode: ep, notify: null };
    }
    const notify = ep.flapping ? 'flapping' : 'firing';
    return { action, episode: firstMessage({ ...ep, notifiedFiring: true }, ctx, now), notify };
  }

  // Firing.
  const escalated = RANK[obs.severity] > RANK[ep.severity];
  ep.severity = obs.severity;
  ep.silenced = silenced;
  if (silenced) return { action, episode: ep, notify: null };
  const policy = effectiveReminder(ep.severity, ctx.reminder ?? 'repeat', ctx.renotifyMs);
  let notify: NotifyKind | null = null;
  if (!ep.notifiedFiring) {
    // A warning still in its first-message hold stays unannounced.
    const holding =
      ep.severity === 'warning' && now - (ep.firedAt ?? now) < (ctx.warningHoldMs ?? 0);
    if (holding) return { action, episode: ep, notify: null };
    // Fired while silenced and the silence has ended (ADR-077), or held as a warning.
    notify = ep.flapping ? 'flapping' : 'firing';
    ep.notifiedFiring = true;
    return { action, episode: firstMessage(ep, ctx, now), notify };
  }
  if (ep.quietSince !== null) {
    // Quiet: only a rise in severity speaks, as a new firing message of that severity.
    if (!escalated) return { action, episode: ep, notify: null };
    return {
      action,
      episode: notified({ ...ep, quietSince: null }, now),
      notify: 'firing',
    };
  }
  if (ep.flapping) {
    notify = null;
  } else if (escalated) {
    notify = 'escalated';
  } else if (policy.policy === 'never') {
    // A rule changed to no reminders: the alert goes quiet without a message.
    return { action, episode: { ...ep, quietSince: now }, notify: null };
  } else if (
    reminderDue(ep, policy.everyMs, now) &&
    (obs.changedAt === undefined || obs.changedAt > ep.lastNotifiedAt!)
  ) {
    notify = 'renotify';
    if (policy.policy === 'once') ep.quietSince = now;
  }
  return { action, episode: notify ? notified(ep, now) : ep, notify };
}

/** What a rejoined episode's details keep beside the observation's: that it did, and its first start. */
function rejoinMarks(prev: Episode): { rejoined: true; firstStartedAt: string } {
  const first = prev.details.firstStartedAt;
  return {
    rejoined: true,
    firstStartedAt: typeof first === 'string' ? first : new Date(prev.startedAt).toISOString(),
  };
}

/** Whether a resolved, announced alert rejoins: its condition is back within the window. */
export function rejoins(prev: Episode, ctx: Pick<StepContext, 'now' | 'rejoinMs'>): boolean {
  return (
    (ctx.rejoinMs ?? 0) > 0 &&
    prev.notifiedFiring &&
    prev.resolvedAt !== null &&
    ctx.now - prev.resolvedAt <= ctx.rejoinMs!
  );
}

/** Whether a firing, announced alert's reminder is due at `now`. */
export function reminderDue(ep: Episode, everyMs: number, now: number): boolean {
  return everyMs > 0 && ep.lastNotifiedAt !== null && now - ep.lastNotifiedAt >= everyMs;
}

/** The first message: on a 'never' rule a warning goes quiet with it. */
function firstMessage(ep: Episode, ctx: StepContext, now: number): Episode {
  const policy = effectiveReminder(ep.severity, ctx.reminder ?? 'repeat', ctx.renotifyMs);
  return notified({ ...ep, quietSince: policy.policy === 'never' ? now : null }, now);
}

/**
 * One alert, one stream: when some alerts of a rule and cluster send a reminder, the other
 * firing, announced, non-quiet alerts of the same policy whose reminder would fall due within
 * the next interval join that message, and their clocks reset with it. Without this each
 * alert's clock drifts from its own firing time and an alert gets its own reminders beside the
 * grouped ones. Pure: returns the episodes that join (already updated) by key.
 */
export function joinReminders<K>(
  candidates: { key: K; episode: Episode; changedSince: boolean }[],
  reminding: Episode[],
  reminder: Reminder,
  renotifyMs: number,
  now: number,
): Map<K, Episode> {
  const joined = new Map<K, Episode>();
  const policies = new Set(
    reminding.map((ep) => {
      const p = effectiveReminder(ep.severity, reminder, renotifyMs);
      return `${p.policy}:${p.everyMs}`;
    }),
  );
  for (const c of candidates) {
    const ep = c.episode;
    if (
      ep.state !== 'firing' ||
      !ep.notifiedFiring ||
      ep.quietSince !== null ||
      ep.silenced ||
      ep.flapping ||
      ep.lastNotifiedAt === null ||
      ep.lastNotifiedAt >= now ||
      !c.changedSince
    ) {
      continue;
    }
    const p = effectiveReminder(ep.severity, reminder, renotifyMs);
    if (p.everyMs <= 0 || !policies.has(`${p.policy}:${p.everyMs}`)) continue;
    // Due within the next interval: it would otherwise send on its own before the group's next.
    if (ep.lastNotifiedAt + p.everyMs > now + p.everyMs) continue;
    joined.set(
      c.key,
      notified({ ...ep, quietSince: p.policy === 'once' ? now : ep.quietSince }, now),
    );
  }
  return joined;
}

function notified(ep: Episode, now: number): Episode {
  return { ...ep, lastNotifiedAt: now, notifySeq: ep.notifySeq + 1 };
}

export function maxSeverity(a: Severity, b: Severity): Severity {
  return RANK[a] >= RANK[b] ? a : b;
}
