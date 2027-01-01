// SPDX-License-Identifier: AGPL-3.0-only
// What something was that is gone, in words (ADR-367): a container, a pod, a workload or a service
// whose page was opened after its end. What isn't known has no card and no sentence.
import type { EgressPlace, Gone } from '@watchlog/api-types';
import { listed, momentOf, placeName, type MapRange, type Speaker } from './egressMap';

export type GoneAsk =
  | { kind: 'container'; host: string; name: string }
  | { kind: 'pod'; namespace: string; name: string }
  | { kind: 'workload'; namespace: string; workloadKind: string; name: string }
  | { kind: 'workload'; host: string; workloadKind: 'Service' | 'ProcessGroup'; name: string };

export const GONE_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob'];

/** GET /clusters/:id/gone for one thing. */
export const gonePath = (clusterId: string, ask: GoneAsk): string =>
  `/clusters/${clusterId}/gone?${new URLSearchParams(ask).toString()}`;

type Says = Speaker;
const DAY_S = 86_400;

/** "40 seconds", "12 minutes", "3 hours", "5 days". */
export function ranFor(ms: number, t: Says['t']): string {
  const s = Math.max(1, Math.round(ms / 1000));
  const [unit, n] =
    s < 120
      ? (['seconds', s] as const)
      : s < 7200
        ? (['minutes', Math.round(s / 60)] as const)
        : s < 2 * DAY_S
          ? (['hours', Math.round(s / 3600)] as const)
          : (['days', Math.round(s / DAY_S)] as const);
  return t(`gone.for.${unit}`, { n }, n);
}

/** "This container", "This pod", "This Deployment", "This service". */
export function goneWhat(ask: GoneAsk, t: Says['t']): string {
  if (ask.kind !== 'workload') return t(`gone.what.${ask.kind}`);
  if (ask.workloadKind === 'Service') return t('gone.what.service');
  if (ask.workloadKind === 'ProcessGroup') return t('gone.what.process');
  return GONE_KINDS.includes(ask.workloadKind)
    ? t('gone.what.kind', { kind: ask.workloadKind })
    : t('gone.what.workload');
}

const whereOf = (ask: GoneAsk, t: Says['t']) =>
  'host' in ask ? t('gone.on', { name: ask.host }) : t('gone.in', { name: ask.namespace });

/** "bash:5" of `docker.io/library/bash:5@sha256:…`; the short id of one without a name. */
export function imageOf(image: string): string {
  const named = image.split('@')[0]!;
  const last = named.slice(named.lastIndexOf('/') + 1);
  return last.startsWith('sha256:') ? last.slice(7, 19) : last;
}

export interface GoneCardWords {
  id: 'image' | 'tried' | 'end';
  label: string;
  value: string;
  sub: string;
}

function triedCard(g: Gone, s: Says): GoneCardWords | null {
  const tried = g.tried;
  if (!tried?.count) return null;
  const { t } = s;
  const names = tried.places.map((p) =>
    placeName(
      { name: p.name, kind: p.kind as EgressPlace['kind'], port: p.port, places: 1, new: 0 },
      s,
    ),
  );
  const shut = tried.places.filter((p) => p.through === false).length;
  const known = tried.places.every((p) => p.through !== null);
  const never = shut === tried.places.length;
  return {
    id: 'tried',
    label: t(never ? 'gone.tried' : 'gone.talked'),
    value: listed(names, tried.count, t),
    sub: never
      ? t('gone.never')
      : shut
        ? t('gone.someNever', { n: shut, of: tried.count }, shut)
        : known
          ? t('gone.through')
          : '',
  };
}

function endCard(g: Gone, t: Says['t']): GoneCardWords | null {
  if (!g.end) return null;
  const { how, code } = g.end;
  return {
    id: 'end',
    label: t('gone.ended'),
    value: t(`gone.end.${how}`),
    sub:
      code !== null && (how !== 'finished' || code !== 0)
        ? t('gone.code', { code })
        : how === 'finished'
          ? t('gone.fine')
          : '',
  };
}

function imageCard(g: Gone, ask: GoneAsk, t: Says['t']): GoneCardWords | null {
  if (!g.image) return null;
  const sub = g.compose
    ? g.compose.service
      ? t('gone.compose', { service: g.compose.service, project: g.compose.project })
      : t('gone.composeProject', { project: g.compose.project })
    : g.owner
      ? t('gone.owner', { kind: g.owner.kind, name: g.owner.name })
      : ask.kind === 'container'
        ? t('gone.noCompose')
        : ask.kind === 'pod'
          ? t('gone.noOwner')
          : '';
  return { id: 'image', label: t('gone.image'), value: imageOf(g.image), sub };
}

export interface GoneWords {
  title: string;
  line: string;
  cards: GoneCardWords[];
  /** "24 more like it ran that day, all from the same image." */
  more: string;
  /** The way to the one-offs on the Egress page. */
  map: { label: string; range: MapRange } | null;
}

/** How many of one image in a day make it likely that a script starts them. */
const SCRIPT = 3;

export function goneWords(g: Gone, ask: GoneAsk, s: Says): GoneWords {
  const { t } = s;
  const what = goneWhat(ask, t);
  const where = whereOf(ask, t);
  // What ran for days says when it ended; a short one when it began.
  const short = g.ranMs !== null && g.ranMs < DAY_S * 1000;
  const when =
    short && g.from
      ? momentOf(g.from, s)
      : g.to
        ? t('gone.until', { when: momentOf(g.to, s) })
        : '';
  const on = { name: g.name, where, when };
  const more: string[] = [];
  if (g.alike) {
    more.push(t('gone.alike', { n: g.alike }, g.alike));
    if (ask.kind === 'container' && g.alike >= SCRIPT)
      more.push(t('gone.script', { name: ask.host }));
  }
  const all = g.onMap && g.onMap.runs === g.alike + 1 ? g.onMap.runs : 0;
  return {
    title:
      g.ranMs === null
        ? t('gone.title', { what })
        : t('gone.titleRan', { what, time: ranFor(g.ranMs, t) }),
    line: when ? t('gone.line', on) : t('gone.lineNoTime', on),
    cards: [imageCard(g, ask, t), triedCard(g, s), endCard(g, t)].filter((c) => c !== null),
    more: more.join(' '),
    map: g.onMap && {
      range: g.onMap.range,
      label: all ? (all > 1 ? t('gone.seeAll', { n: all }) : t('gone.seeIt')) : t('gone.seeThem'),
    },
  };
}

/** Nothing is kept of it: its name and place, and no claim that it ever was there. */
export const nothingKept = (ask: GoneAsk, t: Says['t']): string =>
  t('gone.nothing', { name: ask.name, where: whereOf(ask, t) });
