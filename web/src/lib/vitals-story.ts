// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310): GET /overview/all/replay?problem=
// answers its steps as codes and facts; this words them (en.json `vitals.story.`), puts them on
// the timeline at their real times, and finds each numbered thing on the map. The map's layout is
// never touched: a story only changes colours and opacity, and draws its rings and curves over it.
import type { VitalsStory, VitalsStoryStep, VitalsStoryThing } from '@watchlog/api-types';
import { headlineLine, say, stepLine } from './causes';
import { subjectKey, type Circle, type VitalsLayout } from './vitals-layout';

export type { VitalsStory, VitalsStoryStep, VitalsStoryThing };

type Translate = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/** How long each step shows while playing. */
export const STEP_MS = 2600;

/** The address's id for a problem: `<cluster>:alert:<alert>`, as `?problem=` and the API take it. */
export const ALERT_PROBLEM = /^([0-9a-f-]{36}):alert:([0-9a-f-]{36})$/;

/** The id the story is asked with: the Vitals row's own when it names an alert, else its first alert's. */
export function storyId(row: {
  id: string;
  alerts: { id: string }[];
  places: { cluster: { id: string } }[];
}): string | null {
  if (ALERT_PROBLEM.test(row.id)) return row.id;
  const cluster = row.places[0]?.cluster.id;
  const alert = row.alerts[0]?.id;
  return cluster && alert ? `${cluster}:alert:${alert}` : null;
}

/** The Vitals row an address's id belongs to: the same id, or the row that holds its alert. */
export function rowOf<T extends { id: string; alerts: { id: string }[] }>(
  rows: T[],
  id: string,
): T | null {
  const alert = ALERT_PROBLEM.exec(id)?.[2];
  return (
    rows.find((r) => r.id === id) ?? rows.find((r) => r.alerts.some((a) => a.id === alert)) ?? null
  );
}

// --- The timeline ------------------------------------------------------------------------------
export interface Timeline {
  /** Where it starts: a little before the first step, so its mark isn't on the edge. */
  start: number;
  /** Now, or when it resolved. */
  end: number;
  /** Each step's place on it, 0 to 100. */
  pct: number[];
}

/** The timeline from a little before the story's first step to now (or when it resolved). */
export function timeline(story: VitalsStory): Timeline {
  const from = Date.parse(story.from);
  const end = Math.max(from + 60_000, Date.parse(story.to ?? story.now));
  const pad = Math.max(60_000, Math.round((end - from) * 0.08));
  const start = Math.floor((from - pad) / 60_000) * 60_000;
  const span = end - start;
  return {
    start,
    end,
    pct: story.steps.map(
      (s) =>
        Math.round(Math.min(100, Math.max(0, ((Date.parse(s.at) - start) / span) * 100)) * 10) / 10,
    ),
  };
}

/**
 * The marks as drawn: at their real times, except that marks closer than `minPct` (24 px of the
 * timeline) are moved apart, in order, as little as it takes, so each can be pressed; when they
 * can't all fit, evenly.
 */
export function spaceMarks(pct: number[], minPct: number): number[] {
  const n = pct.length;
  if (n < 2 || minPct <= 0) return [...pct];
  if (minPct * (n - 1) > 100) return pct.map((_, i) => Math.round((i / (n - 1)) * 1000) / 10);
  const out = [...pct];
  for (let i = 1; i < n; i++) out[i] = Math.max(out[i]!, out[i - 1]! + minPct);
  if (out[n - 1]! > 100) {
    out[n - 1] = 100;
    for (let i = n - 2; i >= 0; i--) out[i] = Math.min(out[i]!, out[i + 1]! - minPct);
  }
  return out.map((v) => Math.round(Math.max(0, Math.min(100, v)) * 10) / 10);
}

// --- Words ---------------------------------------------------------------------------------------
/** A thing's name: what it is, or its alert's title when it names nothing with a page. */
export const thingName = (th: VitalsStoryThing | undefined): string =>
  th ? (th.subject?.name ?? th.title) : '';

/** "18 minutes", "2 hours 5 minutes", "40 seconds". */
export function duration(t: Translate, seconds: number): string {
  if (seconds < 60) return t('vitals.story.duration.seconds', { n: seconds }, seconds);
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('vitals.story.duration.minutes', { n: minutes }, minutes);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = t('vitals.story.duration.hours', { n: h }, h);
  return m ? `${hours} ${t('vitals.story.duration.minutes', { n: m }, m)}` : hours;
}

/** The kinds of change Recent changes names, and how the step's title says them. */
const CHANGE_TITLE: Record<string, string> = {
  release: 'version',
  image: 'version',
  rollout: 'rollout',
  compose: 'compose',
  recreate: 'recreate',
  scale: 'scale',
  unit_changed: 'unit',
  service_restart: 'restart',
  external: 'changed',
};
/** The probable cause's change steps (causes.step.<code>), and how the title says them. */
const STEP_TITLE: Record<string, string> = {
  executable_changed: 'version',
  changed_image: 'version',
  rolled_out: 'rollout',
  scaled: 'scale',
  changed_external: 'changed',
};

export interface StepWords {
  /** Right of "Step N of M": Change, Started here, Reached, Still open, Resolved. */
  kind: string;
  title: string;
  why: string;
}

/**
 * A step in words. `side` is the story's cluster or fleet kind: a Kubernetes node, a server
 * (ADR-124: each side its own words).
 */
export function stepWords(
  t: Translate,
  story: VitalsStory,
  step: VitalsStoryStep,
  clock: (ms: number) => string,
): StepWords {
  const thing = (n: number | null | undefined) => story.things.find((x) => x.n === n);
  const origin = thingName(thing(1));
  const side = story.cluster.kind === 'server' ? 'server' : 'node';
  switch (step.kind) {
    case 'change': {
      const c = step.change!;
      const how =
        (c.step ? STEP_TITLE[c.step.code] : null) ?? (c.kind ? CHANGE_TITLE[c.kind] : null);
      const facts = { name: c.name, ...c.facts };
      const title = t(`vitals.story.change.${how ?? 'changed'}`, facts);
      const before = duration(t, c.before);
      const why = c.step
        ? t('vitals.story.change.whyCause', {
            fact: say(t, stepLine(c.step)).replace(/\.$/, ''),
            before,
          })
        : t('vitals.story.change.why', { time: clock(Date.parse(step.at)), before });
      return { kind: t('vitals.story.kind.change'), title, why };
    }
    case 'started': {
      const c = step.cause;
      const headline = c ? say(t, headlineLine(c)).replace(/\.$/, '') : null;
      const why = !c
        ? t('vitals.story.started.plain')
        : c.state === 'none'
          ? t('vitals.story.started.none', { headline })
          : t(`vitals.story.started.${c.state}`, { headline });
      return {
        kind: t('vitals.story.kind.started'),
        title: thing(step.thing)?.title ?? origin,
        why,
      };
    }
    case 'reached':
      return {
        kind: t('vitals.story.kind.reached'),
        title: thing(step.thing)?.title ?? '',
        why: linkWords(t, step, side),
      };
    case 'now':
    case 'resolved': {
      const e = step.end!;
      const d = duration(t, e.seconds);
      const kind = t(`vitals.story.kind.${step.kind}`);
      if (e.count <= 1)
        return {
          kind,
          title: t('vitals.story.end.alone'),
          why: t(`vitals.story.end.alone_${step.kind}`, { d }),
        };
      if (step.kind === 'resolved')
        return {
          kind,
          title: t('vitals.story.end.resolved', { d }),
          why: t('vitals.story.end.resolvedWhy', { n: e.count }, e.count),
        };
      return {
        kind,
        title: t('vitals.story.end.open', { n: e.count, d }, e.count),
        why: e.clears
          ? t('vitals.story.end.clears', { name: origin })
          : t('vitals.story.end.evidence'),
      };
    }
  }
}

/** Why a thing is linked, with the fact (README: "the step's second line says why"). */
function linkWords(t: Translate, step: VitalsStoryStep, side: 'server' | 'node'): string {
  const l = step.link;
  if (!l) return '';
  const f = l.facts;
  switch (l.code) {
    case 'calls': {
      const pct = typeof f.failedPct === 'number' ? f.failedPct : null;
      const base =
        typeof f.perMin === 'number'
          ? t('vitals.story.link.callsRate', { ...f, perMin: Math.round(f.perMin) })
          : t('vitals.story.link.calls', f);
      return pct === null ? `${base}.` : `${base}; ${t('vitals.story.link.failed', { pct })}`;
    }
    case 'routes':
      return t('vitals.story.link.routes', f);
    case 'inside':
      return t('vitals.story.link.inside', f);
    case 'same_host':
      return f.thing
        ? t(`vitals.story.link.runsOn_${side}`, f)
        : t(`vitals.story.link.sameHost_${side}`, f);
  }
}

// --- On the map ----------------------------------------------------------------------------------
export interface StoryMark {
  n: number;
  circle: Circle;
  cellId: string;
  /** Its cell's id and the map's own key for it (a named circle's or a dot's): unique on the map. */
  key: string;
}

/**
 * Each numbered thing's circle on the map: by its subject (a named circle or a healthy dot), else
 * by the Vitals row that holds its alert. A thing the map doesn't draw has no mark; the box still
 * names it.
 */
export function storyMarks(
  story: VitalsStory,
  layout: VitalsLayout,
  rows: { id: string; alerts: { id: string }[] }[],
): StoryMark[] {
  const out: StoryMark[] = [];
  for (const th of story.things) {
    const want = th.subject ? subjectKey(th.subject) : null;
    const row = rows.find((r) => r.alerts.some((a) => a.id === th.alertId))?.id ?? null;
    let found: StoryMark | null = null;
    for (const cell of layout.cells) {
      for (const k of cell.categories) {
        const named =
          k.things.find((x) => !x.more && x.subject && want && subjectKey(x.subject) === want) ??
          k.things.find((x) => !x.more && row && x.problemId === row);
        if (named) {
          found = {
            n: th.n,
            circle: named.circle,
            cellId: cell.id,
            key: `${cell.id}|${named.key}`,
          };
          break;
        }
        const dot = want ? k.dots.find((d) => d.subject && subjectKey(d.subject) === want) : null;
        if (dot) {
          found = { n: th.n, circle: dot, cellId: cell.id, key: `${cell.id}|${dot.key}` };
          break;
        }
      }
      if (found) break;
    }
    if (found && !out.some((m) => m.key === found!.key)) out.push(found);
  }
  return out;
}

/** The dashed spread curve from one circle to another: bowed to one side, from edge to edge. */
export function spreadPath(a: Circle, b: Circle): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  const sx = a.x + ux * (a.r + 3);
  const sy = a.y + uy * (a.r + 3);
  const ex = b.x - ux * (b.r + 3);
  const ey = b.y - uy * (b.r + 3);
  // Bowed by a fifth of its length, on its left.
  const bow = Math.min(80, d * 0.2);
  const mx = (sx + ex) / 2 - uy * bow;
  const my = (sy + ey) / 2 + ux * bow;
  const r = (v: number) => Math.round(v * 10) / 10;
  return `M${r(sx)} ${r(sy)} Q ${r(mx)} ${r(my)}, ${r(ex)} ${r(ey)}`;
}

/** Where each thing's step is in the list: when its ring turns red. */
export function reachedAt(story: VitalsStory): Map<number, number> {
  const out = new Map<number, number>();
  story.steps.forEach((s, i) => {
    if (s.thing !== null && (s.kind === 'started' || s.kind === 'reached') && !out.has(s.thing))
      out.set(s.thing, i);
  });
  return out;
}
