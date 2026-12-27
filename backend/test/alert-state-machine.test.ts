// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  CRITICAL_REPEAT_MS,
  FLAP_QUIET_MS,
  joinReminders,
  reminderDefaults,
  step,
  WARNING_MESSAGE_HOLD_MS,
  type Episode,
  type Observation,
  type StepContext,
  type StepResult,
} from '../src/modules/alerts/state-machine.js';
import { isSilenced } from '../src/modules/alerts/silences.js';

const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);
const CYCLE = 30_000;
const obs = (over: Partial<Observation> = {}): Observation => ({
  fingerprint: 'fp',
  severity: 'warning',
  labels: { namespace: 'wl-test', workload: 'web' },
  details: {},
  ...over,
});

/** Drives one fingerprint through cycles; `true`/Observation means the condition holds. */
function run(
  cycles: (boolean | Observation)[],
  opts: Partial<Omit<StepContext, 'now'>> & { start?: number; prev?: Episode | null } = {},
) {
  let ep: Episode | null = opts.prev ?? null;
  const notes: { at: number; kind: string }[] = [];
  const results: StepResult[] = [];
  cycles.forEach((c, i) => {
    const now = (opts.start ?? T0) + i * CYCLE;
    const res = step(ep, c === false ? null : c === true ? obs() : c, {
      now,
      forMs: opts.forMs ?? 0,
      renotifyMs: opts.renotifyMs ?? 0,
      reminder: opts.reminder,
      warningHoldMs: opts.warningHoldMs,
      silenced: opts.silenced ?? (() => false),
      recentFirings: opts.recentFirings ?? 0,
      rejoinMs: opts.rejoinMs,
    });
    results.push(res);
    if (res.action === 'delete') ep = null;
    if (res.action === 'insert' || res.action === 'update') {
      ep = res.episode;
      if (res.notify) notes.push({ at: i, kind: res.notify });
    }
  });
  return { ep: ep as Episode | null, notes, results };
}

describe('alert state machine (ADR-076)', () => {
  it('stays pending until the duration has elapsed, then fires once', () => {
    const { ep, notes } = run([true, true, true, true, true], { forMs: 2 * 60_000 });
    expect(notes).toEqual([{ at: 4, kind: 'firing' }]);
    expect(ep).toMatchObject({ state: 'firing', firedAt: T0 + 4 * CYCLE, notifySeq: 1 });
  });

  it('counts the duration from the time the data gives', () => {
    const { notes } = run([obs({ since: T0 - 5 * 60_000 })], { forMs: 60_000 });
    expect(notes).toEqual([{ at: 0, kind: 'firing' }]);
  });

  it('drops a pending alert whose condition clears, without a message', () => {
    const { ep, notes, results } = run([true, false], { forMs: 120_000 });
    expect(results.map((r) => r.action)).toEqual(['insert', 'delete']);
    expect(ep).toBeNull();
    expect(notes).toEqual([]);
  });

  it('resolves after two false cycles and notifies once', () => {
    const { ep, notes } = run([true, false, true, false, false, false]);
    expect(notes).toEqual([
      { at: 0, kind: 'firing' },
      { at: 4, kind: 'resolved' },
    ]);
    expect(ep).toMatchObject({ state: 'resolved', resolvedAt: T0 + 4 * CYCLE });
  });

  it('re-notifies at the interval while firing', () => {
    const { notes } = run(Array<boolean>(9).fill(true), { renotifyMs: 2 * 60_000 });
    expect(notes).toEqual([
      { at: 0, kind: 'firing' },
      { at: 4, kind: 'renotify' },
      { at: 8, kind: 'renotify' },
    ]);
  });

  it('sends a firing message again when the severity rises, not when it falls', () => {
    const { notes, ep } = run(
      [obs({ severity: 'warning' }), obs({ severity: 'critical' }), obs({ severity: 'warning' })],
      { renotifyMs: 4 * 3_600_000 },
    );
    expect(notes.map((n) => n.kind)).toEqual(['firing', 'escalated']);
    expect(ep!.severity).toBe('warning');
  });

  it('marks the third firing within 30 min as flapping and stays quiet until 15 min false', () => {
    const quiet = FLAP_QUIET_MS / CYCLE;
    const { notes, ep } = run([true, false, true, ...Array<boolean>(quiet + 1).fill(false)], {
      recentFirings: 2,
    });
    expect(notes).toEqual([
      { at: 0, kind: 'flapping' },
      { at: 3 + quiet, kind: 'resolved' },
    ]);
    expect(ep).toMatchObject({ state: 'resolved', flapping: true });
  });
});

describe('silences (ADR-077)', () => {
  it('sends nothing while silenced and one firing message when the silence ends', () => {
    let silenced = true;
    let ep: Episode | null = null;
    const kinds: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      if (i === 2) silenced = false;
      const res = step(ep, obs(), {
        now: T0 + i * CYCLE,
        forMs: 0,
        renotifyMs: 0,
        silenced: () => silenced,
        recentFirings: 0,
      });
      if (res.action === 'insert' || res.action === 'update') {
        ep = res.episode;
        kinds.push(res.notify);
      }
    }
    expect(kinds).toEqual([null, null, 'firing', null]);
  });

  it('sends no resolve when the firing message was never sent', () => {
    const { notes, ep } = run([true, false, false], {
      silenced: (labels) => labels.workload === 'web',
    });
    expect(notes).toEqual([]);
    expect(ep!.state).toBe('resolved');
  });

  it('matches every set field by equality and ignores expired silences', () => {
    const target = { rule: 'r1', cluster: 'c1', namespace: 'wl-test', severity: 'warning' };
    const s = (matchers: Record<string, string>, endsAt = T0 + 1000) => [
      { matchers, startsAt: T0 - 1000, endsAt },
    ];
    expect(isSilenced(s({ namespace: 'wl-test' }), target, T0)).toBe(true);
    expect(isSilenced(s({ namespace: 'wl-test', rule: 'r2' }), target, T0)).toBe(false);
    expect(isSilenced(s({ namespace: 'wl-test' }, T0), target, T0)).toBe(false);
    expect(isSilenced(s({}), target, T0)).toBe(false);
  });
});

const HOUR = 3_600_000;
const MIN = 60_000;

/** Steps one fingerprint at the given offsets from T0; null means the condition is false. */
function at(
  points: [number, Observation | null][],
  ctx: Partial<Omit<StepContext, 'now'>> = {},
  prev: Episode | null = null,
) {
  let ep = prev;
  const notes: { at: number; kind: string }[] = [];
  for (const [offset, o] of points) {
    const res = step(ep, o, {
      now: T0 + offset,
      forMs: 0,
      renotifyMs: 0,
      silenced: () => false,
      recentFirings: 0,
      ...ctx,
    });
    if (res.action === 'delete') ep = null;
    if (res.action === 'insert' || res.action === 'update') {
      ep = res.episode;
      if (res.notify) notes.push({ at: offset, kind: res.notify });
    }
  }
  return { ep: ep!, notes };
}

describe('reminders by severity (quiet alerts)', () => {
  const once = { reminder: 'once' as const, renotifyMs: 24 * HOUR };

  it('new rules: a warning reminds once after a day, a critical one every 4 hours', () => {
    expect(reminderDefaults('warning')).toEqual({ reminder: 'once', renotify_seconds: 86_400 });
    expect(reminderDefaults('critical')).toEqual({ reminder: 'repeat', renotify_seconds: 14_400 });
  });

  it("a warning on a 'once' rule: firing, one reminder a day later, then quiet until it resolves", () => {
    const pts: [number, Observation | null][] = [0, 4, 8, 23.9, 24, 28, 48, 72].map((h) => [
      h * HOUR,
      obs(),
    ]);
    const { ep, notes } = at([...pts, [73 * HOUR, null], [73 * HOUR + 30_000, null]], once);
    expect(notes).toEqual([
      { at: 0, kind: 'firing' },
      { at: 24 * HOUR, kind: 'renotify' },
      { at: 73 * HOUR + 30_000, kind: 'resolved' },
    ]);
    expect(ep.quietSince).toBe(T0 + 24 * HOUR);
  });

  it("a critical alert on a 'once' or 'never' rule repeats every 4 hours and never goes quiet", () => {
    for (const reminder of ['once', 'never'] as const) {
      const crit = obs({ severity: 'critical' });
      const { ep, notes } = at(
        [0, 2, 4, 8, 30].map((h) => [h * HOUR, crit] as [number, Observation]),
        { reminder, renotifyMs: 24 * HOUR },
      );
      expect(notes.map((n) => n.at / HOUR)).toEqual([0, 4, 8, 30]);
      expect(ep.quietSince).toBeNull();
      expect(CRITICAL_REPEAT_MS).toBe(4 * HOUR);
    }
  });

  it("a warning on a 'never' rule is quiet from its firing; rising to critical speaks again", () => {
    const { ep, notes } = at(
      [
        [0, obs()],
        [10 * HOUR, obs()],
        [11 * HOUR, obs({ severity: 'critical' })],
        [15 * HOUR, obs({ severity: 'critical' })],
      ],
      { reminder: 'never', renotifyMs: 0 },
    );
    expect(notes).toEqual([
      { at: 0, kind: 'firing' },
      { at: 11 * HOUR, kind: 'firing' },
      { at: 15 * HOUR, kind: 'renotify' },
    ]);
    expect(ep.quietSince).toBeNull();
  });

  it('a quiet alert falling back to warning stays quiet; a quiet one rising sends firing', () => {
    const quiet = at(
      [
        [0, obs()],
        [24 * HOUR, obs()],
      ],
      once,
    ).ep;
    expect(quiet.quietSince).not.toBeNull();
    const r = at([[30 * HOUR, obs({ severity: 'critical' })]], once, quiet);
    expect(r.notes).toEqual([{ at: 30 * HOUR, kind: 'firing' }]);
    expect(r.ep.quietSince).toBeNull();
  });

  it("the 'repeat' policy keeps its own interval", () => {
    const { notes } = at(
      [0, 1, 2, 3].map((h) => [h * HOUR, obs()] as [number, Observation]),
      { reminder: 'repeat', renotifyMs: HOUR },
    );
    expect(notes.map((n) => n.kind)).toEqual(['firing', 'renotify', 'renotify', 'renotify']);
  });
});

describe('first-message hold for warnings', () => {
  const hold = {
    warningHoldMs: WARNING_MESSAGE_HOLD_MS,
    reminder: 'once' as const,
    renotifyMs: 24 * HOUR,
  };

  it('a warning that resolves within the hold sends neither firing nor resolved', () => {
    const { ep, notes } = at(
      [
        [0, obs()],
        [2 * MIN, obs()],
        [4 * MIN, null],
        [4 * MIN + 30_000, null],
      ],
      hold,
    );
    expect(notes).toEqual([]);
    expect(ep.state).toBe('resolved');
  });

  it('a warning that lasts the hold sends its firing message then, and its resolve later', () => {
    const { notes } = at(
      [
        [0, obs()],
        [4 * MIN, obs()],
        [WARNING_MESSAGE_HOLD_MS, obs()],
        [HOUR, null],
        [HOUR + 30_000, null],
      ],
      hold,
    );
    expect(notes).toEqual([
      { at: WARNING_MESSAGE_HOLD_MS, kind: 'firing' },
      { at: HOUR + 30_000, kind: 'resolved' },
    ]);
  });

  it('a critical alert sends at once, and a held warning that turns critical too', () => {
    expect(at([[0, obs({ severity: 'critical' })]], hold).notes).toEqual([
      { at: 0, kind: 'firing' },
    ]);
    const r = at(
      [
        [0, obs()],
        [MIN, obs({ severity: 'critical' })],
      ],
      hold,
    );
    expect(r.notes).toEqual([{ at: MIN, kind: 'firing' }]);
  });
});

describe('one alert, one stream', () => {
  const firing = (firedAt: number, severity: 'warning' | 'critical' = 'warning'): Episode => ({
    state: 'firing',
    severity,
    labels: {},
    details: {},
    startedAt: firedAt,
    firedAt,
    resolvedAt: null,
    falseSince: null,
    falseCycles: 0,
    lastNotifiedAt: firedAt,
    notifiedFiring: true,
    silenced: false,
    flapping: false,
    notifySeq: 1,
    quietSince: null,
  });

  it('alerts that fired in different cycles join the first one due, and their clocks reset', () => {
    // a fired at 17:38, b and c in later cycles, d on another day; a is due first.
    const now = T0 + 4 * HOUR;
    const a = firing(T0);
    const b = firing(T0 + MIN);
    const c = firing(T0 + 3 * MIN);
    const quiet = { ...firing(T0 + 2 * MIN), quietSince: T0 + 2 * MIN };
    const crit = firing(T0 + MIN, 'critical');
    const joined = joinReminders(
      [
        { key: 'b', episode: b, changedSince: true },
        { key: 'c', episode: c, changedSince: true },
        { key: 'quiet', episode: quiet, changedSince: true },
        { key: 'crit', episode: crit, changedSince: true },
        { key: 'same', episode: firing(now), changedSince: true },
      ],
      [{ ...a, lastNotifiedAt: now }],
      'repeat',
      4 * HOUR,
      now,
    );
    // The critical one has the same 4-hour repeat here, so it joins too; quiet ones never do.
    expect([...joined.keys()].sort()).toEqual(['b', 'c', 'crit']);
    expect(joined.get('b')).toMatchObject({ lastNotifiedAt: now, notifySeq: 2 });
  });

  it("on a 'once' rule the joiners go quiet with the group's one reminder", () => {
    const now = T0 + 24 * HOUR;
    const joined = joinReminders(
      [{ key: 'b', episode: firing(T0 + 5 * HOUR), changedSince: true }],
      [firing(T0)],
      'once',
      24 * HOUR,
      now,
    );
    expect(joined.get('b')!.quietSince).toBe(now);
  });

  it('a grouped alert that has not changed since its last message does not join', () => {
    const joined = joinReminders(
      [{ key: 'b', episode: firing(T0), changedSince: false }],
      [firing(T0)],
      'repeat',
      4 * HOUR,
      T0 + 4 * HOUR,
    );
    expect(joined.size).toBe(0);
  });

  it('a resolved, announced alert back within the rejoin window reopens with no message (ADR-268)', () => {
    const DAY = 86_400_000;
    // Fired, announced and resolved.
    const first = run([true, false, false], { rejoinMs: DAY });
    expect(first.notes.map((n) => n.kind)).toEqual(['firing', 'resolved']);
    const resolved = first.ep!;
    expect(resolved.state).toBe('resolved');
    // Back three hours later: the same episode, firing, quiet, marked, and nothing sent.
    const back = run([true, true, false, false], {
      prev: resolved,
      start: T0 + 3 * 3_600_000,
      rejoinMs: DAY,
      reminder: 'once',
      renotifyMs: DAY,
    });
    expect(back.results[0]).toMatchObject({
      action: 'update',
      notify: null,
      // Open since this time, not since the first (ADR-341), which it still tells.
      episode: {
        state: 'firing',
        resolvedAt: null,
        startedAt: T0 + 3 * 3_600_000,
        firedAt: T0 + 3 * 3_600_000,
        details: { rejoined: true, firstStartedAt: new Date(resolved.startedAt).toISOString() },
      },
    });
    expect(back.notes).toEqual([]);
    expect(back.ep!.state).toBe('resolved');
    // After the window, or without one, or never announced: a new alert.
    const late = run([true], {
      prev: resolved,
      start: resolved.resolvedAt! + DAY + 1,
      rejoinMs: DAY,
    });
    expect(late.results[0]).toMatchObject({ action: 'insert', notify: 'firing' });
    expect(run([true], { prev: resolved, start: T0 + 3_600_000 }).results[0]).toMatchObject({
      action: 'insert',
    });
    const unannounced = { ...resolved, notifiedFiring: false };
    expect(
      run([true], { prev: unannounced, start: T0 + 3_600_000, rejoinMs: DAY }).results[0],
    ).toMatchObject({ action: 'insert' });
  });

  it('reopened again and again, it is open since the newest time and keeps its very first', () => {
    const DAY = 86_400_000;
    let ep = run([true, false, false], { rejoinMs: DAY }).ep!;
    const first = new Date(ep.startedAt).toISOString();
    for (let i = 1; i <= 5; i++) {
      const start = T0 + i * HOUR;
      ep = run([obs({ since: start - 25 * 60_000 }), true, false, false], {
        prev: ep,
        start,
        rejoinMs: DAY,
      }).ep!;
      expect(ep).toMatchObject({
        state: 'resolved',
        startedAt: start - 25 * 60_000,
        firedAt: start,
        details: { rejoined: true, firstStartedAt: first },
      });
    }
  });

  it('an alert reopened before 1.30.2 and still open gets the start of the time it is open now', () => {
    const old = { ...firing(T0), details: { rejoined: true }, quietSince: T0 };
    const since = T0 + 5 * HOUR;
    const { ep } = run([obs({ since }), obs({ since })], { prev: old, start: since + 60_000 });
    expect(ep).toMatchObject({
      startedAt: since,
      details: { rejoined: true, firstStartedAt: new Date(old.startedAt).toISOString() },
    });
  });

  it('a rejoined episode resolves without a message', () => {
    const ep = { ...firing(T0), details: { rejoined: true }, quietSince: T0 };
    const { notes } = at(
      [
        [HOUR, null],
        [HOUR + 30_000, null],
      ],
      {},
      ep,
    );
    expect(notes).toEqual([]);
  });
});
