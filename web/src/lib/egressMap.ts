// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page in words and lines (ADR-367): what the map's answer says as a person would say
// it, where each row stands, and what the box beside the map shows. Pure: the answer, the clock
// and the translations come in. Names of places, apps and images are data from DNS answers and
// container names: they are text here, and a command holds one only as Security's builder allows.
import type {
  EgressApp,
  EgressLine,
  EgressMap,
  EgressPlace,
  EgressPlaceDays,
  EgressQuestion,
} from '@watchlog/api-types';
import { sayPhrase, strangerSteps, type Phrase, type Stranger } from '@watchlog/security-words';
import { clock } from './problem-words';
import { scheduleWords } from './schedule-words';

export type MapRange = EgressMap['range'];
export const MAP_RANGES: MapRange[] = ['24h', '7d', '30d'];
export const RANGE_DAYS: Record<MapRange, number> = { '24h': 1, '7d': 7, '30d': 30 };
type T = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/** What turns the answer into words: vue-i18n's `t`, the reader's clock and what is looked at. */
export interface Speaker {
  t: T;
  now: number;
  range: MapRange;
  side: 'servers' | 'kubernetes';
  /** How many servers or nodes there are. */
  machines: number;
}

// ------------------------------------------------------------------------------ where it stands

export const STEP = 47;
const PAD = 4;
export const SEAT = 46;

/** The rows' middles. The side with more rows takes a step for each, the other spreads out. */
export function layout(left: number, right: number) {
  const rows = Math.max(left, right, 1);
  const height = rows * STEP + PAD * 2;
  const at = (n: number) => (i: number) => PAD + ((height - PAD * 2) / Math.max(1, n)) * (i + 0.5);
  return { height, left: at(left), right: at(right) };
}

type Point = [number, number];
/** A line from a row on the left (0) to one on the right (100), or its first part, up to `t`. */
export function curve(a: number, b: number, t = 1): { d: string; end: Point } {
  const p: [Point, Point, Point, Point] = [
    [0, a],
    [46, a],
    [54, b],
    [100, b],
  ];
  const mix = (x: Point, y: Point): Point => [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t];
  const say = (x: Point) => x.map((v) => v.toFixed(1)).join(' ');
  const q = [mix(p[0], p[1]), mix(p[1], p[2]), mix(p[2], p[3])] as const;
  const r = [mix(q[0], q[1]), mix(q[1], q[2])] as const;
  const end = mix(r[0], r[1]);
  return { d: `M${say(p[0])}C${say(q[0])} ${say(r[0])} ${say(end)}`, end };
}
/** A line that never gets through stops here. */
export const STOP_AT = 0.66;

// ------------------------------------------------------------------------------ words

/** "90 kB", "2.1 GB". */
export function size(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let v = Math.max(0, bytes);
  let i = 0;
  // "0.9 GB" rather than "900 MB", beside other gigabytes.
  while (v >= (i ? 899.5 : 999.5) && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const shown = i >= 2 && v < 9.95 ? Math.round(v * 10) / 10 : Math.round(v);
  return `${shown} ${units[i]}`;
}
/** "2,100": two figures are enough for what is said as "about". */
export function about(n: number): string {
  if (n < 1) return '1';
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
  return (Math.round(n / unit) * unit).toLocaleString('en');
}
const whole = (n: number) => Math.round(n).toLocaleString('en');

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const dayShort = (ms: number) =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
/** "today", "yesterday", "14 Nov". */
export function dayOf(iso: string, s: Pick<Speaker, 't' | 'now'>): string {
  const ms = Date.parse(iso);
  if (sameDay(ms, s.now)) return s.t('egress.map.day.today');
  if (sameDay(ms, s.now - 86_400_000)) return s.t('egress.map.day.yesterday');
  return dayShort(ms);
}
/** "yesterday at 23:14". */
export const momentOf = (iso: string, s: Pick<Speaker, 't' | 'now'>): string =>
  s.t('egress.map.day.at', { day: dayOf(iso, s), time: clock(iso) });
/** "22 minutes ago"; a day further back, the moment. */
export function agoOf(iso: string, s: Pick<Speaker, 't' | 'now'>): string {
  const min = Math.max(0, Math.round((s.now - Date.parse(iso)) / 60_000));
  if (min < 1) return s.t('egress.map.ago.now');
  if (min < 60) return s.t('egress.map.ago.minutes', { n: min }, min);
  const h = Math.round(min / 60);
  return h < 24 ? s.t('egress.map.ago.hours', { n: h }, h) : momentOf(iso, s);
}

/** "a", "a and b", "a, b and c", "a, b and 4 more". */
export function listed(names: string[], total: number, t: T, most = 3): string {
  const rest = Math.max(0, total - names.length);
  const shown = names.length + rest > most ? names.slice(0, most - 1) : names;
  const more = total - shown.length;
  const parts = more > 0 ? [...shown, t('egress.map.andMore', { n: more })] : shown;
  return parts.length < 2
    ? (parts[0] ?? '')
    : t('egress.map.and', { a: parts.slice(0, -1).join(', '), b: parts.at(-1)! });
}

/** In the range, as a word: "today", "in 7 days". */
const during = (s: Speaker) => s.t(`egress.map.during.${s.range}`);
/** "payments", with a capital at the head of a box. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// ------------------------------------------------------------------------------ names

const PORTS: Record<number, string> = {
  22: 'SSH',
  25: 'SMTP',
  53: 'DNS',
  80: 'web',
  443: 'web',
  2375: 'Docker',
  2376: 'Docker',
  3306: 'MySQL',
  5432: 'PostgreSQL',
  5672: 'RabbitMQ',
  6379: 'Redis',
  6443: 'Kubernetes',
  8080: 'web',
  9092: 'Kafka',
  9200: 'Elasticsearch',
  27017: 'MongoDB',
};
/** "SSH", or "port 8444". */
const portWord = (port: number | null, t: T) =>
  port === null ? '' : (PORTS[port] ?? t('egress.map.port', { port }));
/** What answers on a port most of the time needs no number. */
const USUAL = new Set([80, 443]);
export const addressOf = (a: { destination: string; port: number }, t: T): string =>
  a.destination.includes('/') || a.destination.includes(':')
    ? t('egress.map.address', { address: a.destination, port: a.port })
    : USUAL.has(a.port)
      ? a.destination
      : `${a.destination}:${a.port}`;

export function placeName(
  p: Pick<EgressPlace, 'kind' | 'name' | 'port' | 'places' | 'new'>,
  s: Speaker,
): string {
  switch (p.kind) {
    case 'own':
      return s.t('egress.map.place.own', { port: portWord(p.port, s.t) });
    case 'own_network':
      return p.port === null
        ? s.t('egress.map.place.ownNetwork')
        : s.t('egress.map.place.ownNetworkPort', { port: portWord(p.port, s.t) });
    case 'internet':
      return s.t('egress.map.place.internet');
    case 'more':
      return p.new
        ? s.t('egress.map.place.moreNew', { n: p.new }, p.new)
        : s.t('egress.map.place.more', { n: p.places }, p.places);
    default:
      return p.name;
  }
}

/** In the middle of a sentence: "your server, SSH", and a name as it is written. */
function inLine(p: EgressPlace, s: Speaker): string {
  const name = placeName(p, s);
  return p.kind.startsWith('own') ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

const NAMED: Partial<Record<string, string>> = { updates: 'updates', agent: 'agent' };
const sided = (s: Speaker, key: string) => `egress.map.${key}.${s.side}`;
export function appName(a: Pick<EgressApp, 'kind' | 'name' | 'apps'>, s: Speaker): string {
  if (a.kind === 'more') return s.t(sided(s, 'app.more'), { n: a.apps }, a.apps);
  if (a.kind === 'one_off') return s.t(sided(s, 'app.oneOff'));
  // On Kubernetes the agent is a workload with a name of its own.
  const own = s.side === 'servers' || a.kind === 'updates' ? NAMED[a.kind] : undefined;
  return own ? s.t(`egress.map.app.${own}`) : a.name;
}
/** Names as the answer gives them: a one-off's is empty there, because it has none. */
const nameOr = (name: string, s: Speaker) => name || s.t(sided(s, 'app.oneOff'));

/** "every night", or "every hour": how often a timer or CronJob starts it. */
function oftenOf(schedule: string, t: T): string | null {
  const w = scheduleWords(schedule);
  const key = w.key.replace('jobs.when.', '');
  if (key === 'daily') {
    const hours = [...String(w.values?.at ?? '').matchAll(/(\d\d):\d\d/g)].map((m) => Number(m[1]));
    if (hours.length === 1)
      return t(hours[0]! < 6 || hours[0]! > 21 ? 'egress.map.often.night' : 'egress.map.often.day');
    return t('egress.map.often.times', { n: hours.length });
  }
  const own: Record<string, string> = {
    everyMinutes: 'minutes',
    hourlyAt: 'hour',
    everyHours: 'hours',
    everyHoursFrom: 'hours',
    weekdays: 'weekdays',
    weekends: 'weekends',
    on: 'week',
    monthly: 'month',
  };
  const name = own[key];
  if (!name) return null;
  const n = Number(w.values?.n ?? 1);
  return t(`egress.map.often.${name}`, { n }, n);
}

/** "bash" of `docker.io/library/bash`, and what an image without a name has: its short id. */
export const imageShort = (image: string): string =>
  image.startsWith('sha256:') ? image.slice(7) : image.slice(image.lastIndexOf('/') + 1);
function fromImages(images: string[], s: Speaker): string | null {
  if (!images.length) return null;
  return images.length === 1
    ? imageShort(images[0]!)
    : s.t('egress.map.images', { n: images.length }, images.length);
}

/** The small line under an app's name. */
export function appSub(a: EgressApp, s: Speaker): string {
  if (a.kind === 'more')
    return a.new
      ? s.t('egress.map.app.moreNew', { n: a.new }, a.new)
      : s.t('egress.map.app.moreKnown');
  if (a.kind === 'one_off' && a.runs) {
    const from = fromImages(a.runs.images, s);
    const count = s.t(`egress.map.runs.${s.range}`, { n: whole(a.runs.count) });
    return from ? s.t('egress.map.runsFrom', { count, from }) : count;
  }
  // A node's agent is a DaemonSet: one on each node.
  if (a.kind === 'agent' && a.page?.workloadKind === 'DaemonSet' && s.machines)
    return s.t('egress.map.onNodes', { n: s.machines }, s.machines);
  const compose = a.page?.composeProject !== undefined || a.page?.namespace !== undefined;
  const machine =
    a.hosts && a.hosts > 1
      ? s.t('egress.map.onMany', { n: a.hosts }, a.hosts)
      : a.where
        ? compose
          ? a.where
          : s.t('egress.map.on', { name: a.where })
        : '';
  const often = a.schedule ? oftenOf(a.schedule, s.t) : null;
  return [machine, often].filter(Boolean).join(', ');
}

/** "1 in 5 tries fails"; null while nearly all get through. */
export function fails(p: Pick<EgressPlace, 'connections' | 'failed'>, t: T): string | null {
  const part = p.connections ? p.failed / p.connections : 0;
  if (p.failed < 3 || part < 0.05) return null;
  const n = Math.round(1 / part);
  return n < 2 ? t('egress.map.failsMost') : t('egress.map.fails', { n });
}

/** Marked as his, and nothing else is known of it: it is "yours", with a house. */
const isOurs = (p: EgressPlace) => p.icon === 'q' && p.answers?.kind === 'expected';

/** The small line under a place's name. */
export function placeSub(p: EgressPlace, s: Speaker): string {
  if (p.kind === 'more')
    return p.new
      ? p.places > p.new
        ? s.t('egress.map.place.moreAndKnown', { n: p.places - p.new })
        : s.t('egress.map.place.moreAsk')
      : s.t('egress.map.place.allKnown');
  switch (p.state) {
    case 'new':
      return s.t('egress.map.place.newSince', { day: dayOf(p.since, s) });
    case 'open':
      return s.t('egress.map.place.open');
    case 'never':
      return s.t('egress.map.place.never');
    case 'shut':
      return s.t('egress.map.place.shut');
    default:
  }
  const failing = fails(p, s.t);
  if (failing) return failing;
  if (isOurs(p)) return s.t('egress.map.place.yours');
  return whatOf(p, s);
}
/** What a place is: "payments", "no name, only an address". */
function whatOf(p: EgressPlace, s: Speaker): string {
  if (p.what) return s.t(`egress.map.what.${p.what}`);
  if (p.kind === 'own') return s.t('egress.map.place.ownSub');
  // Its name has the port; in the address's network, and no more than that is sure.
  if (p.kind === 'own_network') return s.t('egress.map.place.ownNetworkSub');
  if (p.kind === 'internet') return s.t('egress.map.place.internetSub');
  if (p.kind === 'network') return s.t('egress.map.place.noName');
  return s.t(p.before ? 'egress.map.place.sinceBefore' : 'egress.map.place.since', {
    day: dayOf(p.since, s),
  });
}

// ------------------------------------------------------------------------------ icons

/** Our own simple icons (no brand's logo), one path each on a 24 × 24 field. */
export const ICONS = {
  dots: 'M6 12v.1M12 12v.1M18 12v.1',
  card: 'M3 6h18v12H3zM3 10h18',
  msg: 'M4 5h16v11H9l-5 4z',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  store: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
  key: 'M15 9a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM11 13v8M11 17h4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  up: 'M12 19V5M6 11l6-6 6 6',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  q: 'M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 18v.1',
  home: 'M4 11l8-7 8 7M6 10v10h12V10',
  cart: 'M3 4h3l2 11h10l2-8H7M9 20v.1M17 20v.1',
  gear: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  save: 'M5 3h11l3 3v15H5zM8 3v6h7V3M8 21v-7h8v7',
  srv: 'M4 4h16v7H4zM4 13h16v7H4zM7 7.500v.1M7 16.500v.1',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
} as const;
export type IconName = keyof typeof ICONS;

/** An app's icon, from a word in its name; a box where nothing fits. Only a picture. */
const BY_NAME: [RegExp, IconName][] = [
  [/backup|dump|restic|borg|snapshot|archive/, 'save'],
  [/cart|checkout|shop|store(front)?$|order|basket/, 'cart'],
  [/pay|billing|invoice|stripe/, 'card'],
  [/mail|smtp|postfix|newsletter/, 'mail'],
  [/chat|bot|notif|message|telegram|slack/, 'msg'],
  [
    /postgres|mysql|maria|mongo|redis|valkey|sqlite|database|(^|-)db($|-)|clickhouse|minio/,
    'store',
  ],
  [/auth|login|cert|vault|oauth|sso|keycloak/, 'key'],
  [/prometheus|grafana|monitor|exporter|agent|prober|metrics|uptime/, 'pulse'],
  [/cron|timer|schedul/, 'clock'],
  [/worker|job|queue|consumer|builder|runner/, 'gear'],
  [/nginx|traefik|caddy|haproxy|proxy|ingress|gateway|envoy/, 'globe'],
  [/api|backend|server|app$|web|front/, 'code'],
];
export function appIcon(a: EgressApp): IconName {
  if (a.kind === 'more') return 'dots';
  if (a.kind === 'one_off') return 'clock';
  if (a.kind === 'agent') return 'pulse';
  if (a.kind === 'updates') return 'up';
  const name = a.name.toLowerCase();
  const found = BY_NAME.find(([re]) => re.test(name));
  return found ? found[1] : a.page?.host && !a.page.container ? 'srv' : 'box';
}
export const placeIcon = (p: EgressPlace): IconName =>
  p.kind === 'more' ? 'dots' : isOurs(p) ? 'home' : p.icon in ICONS ? (p.icon as IconName) : 'q';

// ------------------------------------------------------------------------------ the heading

export type Mood = 'ok' | 'ask' | 'bad' | 'calm';
export interface Heading {
  title: string;
  line: string;
  mood: Mood;
  /** New places of the last 7 days wait: the line's end is a button that shows them. */
  week?: string;
}

const learns = (m: EgressMap) => m.learning.learning || m.learning.firstSeenPending;

/** Why there is no map, if there is none. */
export type Nothing = 'blind' | 'waiting' | 'none' | null;
export function nothingOf(m: EgressMap): Nothing {
  if (m.right.length) return null;
  return m.blind.all ? 'blind' : 'none';
}

export function headingOf(m: EgressMap, s: Speaker): Heading {
  const days = RANGE_DAYS[s.range];
  const n = m.totals.new;
  const places = s.t('egress.map.places', { n: whole(m.totals.places) }, m.totals.places);
  const one = s.side === 'kubernetes' || s.machines === 1;
  const talk = (end: string) =>
    s.t(`egress.map.line.${end}`, {
      who: s.t(
        s.side === 'kubernetes'
          ? 'egress.map.who.cluster'
          : one
            ? 'egress.map.who.server'
            : 'egress.map.who.servers',
      ),
      talk: s.t(one ? 'egress.map.talks' : 'egress.map.talk'),
      places,
    });
  const open = m.right.filter((p) => p.state === 'open');
  if (open.length) {
    const p = open[0]!;
    return {
      mood: 'bad',
      title: s.t('egress.map.title.open'),
      line: s.t('egress.map.line.open', {
        who: capital(
          listed(
            p.who.map((x) => nameOr(x, s)),
            p.whoCount,
            s.t,
          ),
        ),
        place: inLine(p, s),
      }),
    };
  }
  if (learns(m)) {
    const l = m.learning;
    return {
      mood: 'calm',
      title: s.t('egress.map.title.learning'),
      line:
        l.firstSeenPending && !l.learning
          ? s.t('egress.map.line.learningSoon')
          : s.t('egress.map.line.learning', { day: l.day, of: l.of }),
    };
  }
  if (n)
    return {
      mood: 'ask',
      title: s.t(days === 1 ? 'egress.map.title.new' : 'egress.map.title.newDays', { n, days }, n),
      line: talk(m.totals.places > n ? 'others' : 'only'),
    };
  return {
    mood: 'ok',
    title: s.t(days === 1 ? 'egress.map.title.quiet' : 'egress.map.title.quietDays', { days }),
    line: talk(m.waiting ? 'only' : m.totals.places === 1 ? 'allOne' : 'all'),
    ...(m.waiting ? { week: s.t('egress.map.line.week', { n: m.waiting }, m.waiting) } : {}),
  };
}

// ------------------------------------------------------------------------------ the side box

/** What a button in the box does; the page knows how. */
export type Act =
  | 'yes'
  | 'no'
  | 'shut'
  | 'works'
  | 'undo'
  | 'list'
  | 'page'
  | 'security'
  | 'alert'
  | 'week'
  | 'seat-list';
export interface Button {
  act: Act;
  name: string;
  main?: boolean;
}
export type Tone = 'muted' | 'amber' | 'green' | 'red';
export interface Panel {
  /** What the box is about: another one comes in with a small move. */
  id: string;
  kick: string;
  tone: Tone;
  close: boolean;
  head: string;
  text: string;
  facts: { k: string; v: string }[];
  steps: { text: string; cmd?: string }[];
  acts: Button[];
  /** Asks or takes back: only Owners and Admins. */
  answers: boolean;
  /** The place whose days the bars show. */
  days?: string;
}

/** How a seat is pressed: an app's id and a place's key may be the same word. */
export type Pressed = { side: 'left' | 'right'; id: string } | null;
export const samePick = (a: Pressed, b: Pressed) => a?.side === b?.side && a?.id === b?.id;

const daysIn = (s: Speaker) => RANGE_DAYS[s.range];
/** "2,100 a day". */
const often = (connections: number, s: Speaker) =>
  s.t('egress.map.aDay', { n: about(connections / daysIn(s)) });
const sentOf = (s: Speaker, key: string) => s.t(`egress.map.fact.${key}.${s.range}`);
const named = (names: string[], total: number, s: Speaker) =>
  listed(
    names.map((x) => nameOr(x, s)),
    total,
    s.t,
  );

/** At most so many rows of facts in the box, so that it stays as high as the map. */
const FACTS = 7;
function addresses(p: EgressPlace, s: Speaker, room: number): { k: string; v: string }[] {
  // The heading of his own server's box has the port already.
  const all = p.addresses.map((a) => (p.kind === 'own' ? a.destination : addressOf(a, s.t)));
  const most = p.addressCount > room ? room - 1 : room;
  const rows = all.slice(0, most).map((v, i) => ({
    k: i ? '' : s.t('egress.map.fact.address'),
    v,
  }));
  const more = p.addressCount - rows.length;
  return more > 0 ? [...rows, { k: '', v: s.t('egress.map.andMore', { n: more }) }] : rows;
}

/** What the three steps after "No" are about, by what the agent sent of it. */
export function strangerOf(q: EgressQuestion): Stranger {
  const x = q.source;
  if (x.image !== undefined)
    return { kind: 'image', name: x.image, ...(x.namespace ? { namespace: x.namespace } : {}) };
  if (x.composeService !== undefined)
    return { kind: 'compose', name: x.composeService, project: x.composeProject! };
  if (x.container !== undefined) return { kind: 'container', name: x.container };
  if (x.namespace !== undefined)
    return {
      kind: 'workload',
      name: x.workload!,
      namespace: x.namespace,
      workloadKind: x.workloadKind!,
    };
  return { kind: x.workloadKind === 'Service' ? 'service' : 'group', name: x.workload! };
}

/** "six", "14". */
const inWords = (n: number, t: T) => (n <= 12 ? t(`egress.map.number.${n}`) : whole(n));

/** Who, when it began, whether anything else of his talks to it, and how much went out. */
function askText(q: EgressQuestion, m: EgressMap, s: Speaker): string {
  const text = askWords(q, m, s, !q.reached);
  const tries = Math.max(1, Math.round(q.connections));
  return q.reached ? text : s.t('egress.map.ask.failed', { text, n: whole(tries) }, tries);
}
function askWords(q: EgressQuestion, m: EgressMap, s: Speaker, shut: boolean): string {
  const who = named(q.apps, q.appCount, s);
  const sends = q.sent >= q.received;
  const first = {
    who: capitalName(who, q.apps, s),
    when: momentOf(q.first, s),
  };
  const u = m.question?.updated;
  const began = s.t(`egress.map.ask.${shut ? 'try' : sends ? 'send' : 'ask'}`, first);
  if (u) {
    const min = Math.max(1, Math.round((Date.parse(q.first) - Date.parse(u.at)) / 60_000));
    const values = { first: began, n: inWords(min, s.t), to: u.to ?? '' };
    return s.t(u.to ? 'egress.map.ask.updatedTo' : 'egress.map.ask.updated', values, min);
  }
  const others = q.others.length
    ? s.t(
        shut ? 'egress.map.ask.othersTry' : 'egress.map.ask.others',
        { who: named(q.others, q.others.length, s) },
        q.others.length,
      )
    : s.t(shut ? 'egress.map.ask.nobodyTry' : 'egress.map.ask.nobody');
  const much = q.sent >= 1e6 ? s.t('egress.map.ask.wentOut', { size: size(q.sent) }) : '';
  return s.t('egress.map.ask.all', { first: began, others: `${others}${much}` });
}
/** A name keeps its letters at the head of a sentence; words of ours begin with a capital. */
const capitalName = (text: string, names: string[], s: Speaker) =>
  names[0] ? text : capital(text || s.t(sided(s, 'app.oneOff')));

function questionPanel(
  m: EgressMap,
  q: EgressQuestion,
  n: number,
  s: Speaker,
  close: boolean,
): Panel {
  const asked = m.questions[0] === q ? m.question : null;
  const head = addressOf({ destination: q.destination, port: q.port }, s.t);
  const also = q.items
    .filter((x) => x.destination !== q.destination || x.port !== q.port)
    .map((x) => addressOf(x, s.t));
  // Where no try got through, nothing was sent: the tries are the fact.
  const facts = q.reached
    ? [{ k: s.t('egress.map.fact.sentNew'), v: size(q.sent) }]
    : [
        { k: sentOf(s, 'tries'), v: whole(Math.max(1, Math.round(q.connections))) },
        { k: s.t('egress.map.fact.through'), v: whole(0) },
      ];
  const usual = asked?.usual;
  if (!q.reached) {
    // Nothing to compare.
  } else if (usual && q.sent >= q.received)
    facts.push({
      k: s.t('egress.map.fact.usual', { who: nameOr(q.apps[0] ?? '', s) }),
      v: s.t('egress.map.fact.usualTo', { size: size(usual.perDay), place: usual.name }),
    });
  else facts.push({ k: s.t('egress.map.fact.receivedNew'), v: size(q.received) });
  if (asked && asked.updated !== undefined)
    facts.push({
      k: s.t('egress.map.fact.updated'),
      v: asked.updated
        ? s.t('egress.map.fact.updatedYes', { time: clock(asked.updated.at) })
        : s.t('egress.map.fact.no'),
    });
  // "Yes" marks these too, so they are named.
  for (const [i, v] of also.slice(0, also.length > 3 ? 2 : 3).entries())
    facts.push({ k: i ? '' : s.t('egress.map.fact.also'), v });
  if (also.length > 3) facts.push({ k: '', v: s.t('egress.map.andMore', { n: also.length - 2 }) });
  return {
    id: `ask ${q.place}`,
    kick:
      m.totals.new > 1
        ? s.t('egress.map.ask.kickOf', { i: n + 1, n: m.totals.new })
        : s.t('egress.map.ask.kick'),
    tone: 'amber',
    close,
    head,
    text: askText(q, asked ? m : { ...m, question: null }, s),
    facts,
    steps: [],
    acts: [
      { act: 'yes', name: s.t('egress.map.act.yes'), main: true },
      { act: 'no', name: s.t('egress.map.act.no') },
    ],
    answers: true,
  };
}

/** "No": what it says, what stops it and the keys it could read, for him to run. */
function notOursPanel(q: EgressQuestion, s: Speaker): Panel {
  const render = (key: string, values: Record<string, unknown>) =>
    s.t(`security.words.${key}`, values);
  const say = (x: Phrase) => sayPhrase(x, render, { at: String, date: String });
  const source = strangerOf(q);
  const on = source.kind === 'workload' || source.namespace ? null : q.source.host;
  return {
    id: `no ${q.place}`,
    kick: s.t('egress.map.no.kick'),
    tone: 'red',
    close: true,
    head: s.t(source.kind === 'image' ? 'egress.map.no.headOneOff' : 'egress.map.no.head', {
      who: nameOr(q.apps[0] ?? '', s),
    }),
    text: on ? s.t('egress.map.no.textOn', { name: on }) : s.t('egress.map.no.text'),
    facts: [],
    steps: strangerSteps(source).map((x) => ({
      text: say(x.text),
      ...(x.cmd ? { cmd: x.cmd } : {}),
    })),
    acts: [
      { act: 'security', name: s.t('egress.map.act.security'), main: true },
      { act: 'yes', name: s.t('egress.map.act.wasOurs') },
    ],
    answers: true,
  };
}

function neverPanel(p: EgressPlace, s: Speaker): Panel {
  const shut = p.state === 'shut';
  const open = p.state === 'open';
  const own = p.kind === 'own' && p.port !== null;
  const who = named(p.who, p.whoCount, s);
  const facts = [
    { k: sentOf(s, 'tries'), v: whole(p.connections) },
    { k: s.t('egress.map.fact.through'), v: whole(Math.max(0, p.connections - p.failed)) },
  ];
  return {
    id: `${p.state} ${p.key}`,
    kick: s.t(`egress.map.${open ? 'open' : shut ? 'shut' : 'never'}.kick`),
    tone: open ? 'red' : 'muted',
    close: true,
    head: own ? s.t('egress.map.never.own', { port: p.port }) : placeName(p, s),
    text: open
      ? s.t('egress.map.open.text', { who: capitalName(who, p.who, s) })
      : shut
        ? s.t('egress.map.shut.text')
        : s.t(
            own || p.kind === 'own_network' ? 'egress.map.never.text' : 'egress.map.never.textOut',
            { who: capitalName(who, p.who, s), n: whole(p.connections), during: during(s) },
          ),
    facts: [...facts, ...addresses(p, s, FACTS - facts.length)],
    steps: [],
    acts: open
      ? [
          ...(p.alertId
            ? [{ act: 'alert' as const, name: s.t('egress.map.act.alert'), main: true }]
            : []),
          ...(p.answers ? [{ act: 'undo' as const, name: s.t('egress.map.act.notShut') }] : []),
        ]
      : shut
        ? p.answers
          ? [{ act: 'undo', name: s.t('egress.map.act.undo') }]
          : []
        : [
            { act: 'shut', name: s.t('egress.map.act.shut'), main: true },
            { act: 'works', name: s.t('egress.map.act.works') },
          ],
    answers: true,
  };
}

function placePanel(p: EgressPlace, s: Speaker): Panel {
  const who = named(p.who, p.whoCount, s);
  const many = p.whoCount > 1 || p.who[0] === '';
  const values = {
    who: capitalName(who, p.who, s),
    talk: s.t(many ? 'egress.map.talk' : 'egress.map.talks'),
    n: about(p.connections / daysIn(s)),
    day: dayOf(p.since, s),
  };
  const since = p.before ? 'Before' : '';
  const perDay = p.connections / daysIn(s);
  const text = !p.connections
    ? s.t(`egress.map.known.quiet${since}`, values)
    : s.t(`egress.map.known.text${since}`, values, perDay < 1.5 ? 1 : 2);
  const failing = fails(p, s.t);
  const facts = [
    { k: sentOf(s, 'sent'), v: size(p.sent) },
    { k: sentOf(s, 'received'), v: size(p.received) },
    ...(failing
      ? [
          {
            k: s.t('egress.map.fact.failed'),
            v: s.t('egress.map.fact.failedOf', { n: whole(p.failed), of: whole(p.connections) }),
          },
        ]
      : []),
  ];
  const its = addresses(p, s, FACTS - facts.length);
  return {
    id: `place ${p.key}`,
    kick: failing
      ? capital(failing)
      : isOurs(p)
        ? s.t('egress.map.known.yours')
        : capital(whatOf(p, s)),
    tone: failing ? 'amber' : 'muted',
    close: true,
    head: placeName(p, s),
    text,
    facts: [...facts, ...its],
    steps: [],
    acts: [
      ...(p.addressCount > its.filter((x) => x.v).length || p.addressCount > its.length
        ? [
            {
              act: 'seat-list' as const,
              name: s.t('egress.map.act.addresses', { n: whole(p.addressCount) }),
            },
          ]
        : []),
      ...(p.answers ? [{ act: 'undo' as const, name: s.t('egress.map.act.notOurs') }] : []),
    ],
    answers: true,
    days: p.key,
  };
}

function appPanel(a: EgressApp, m: EgressMap, s: Speaker): Panel {
  const names = new Map(m.right.map((p) => [p.key, placeName(p, s)]));
  const shown = a.places
    .filter((p) => names.has(p.key))
    .slice(0, a.count > FACTS ? FACTS - 1 : FACTS);
  const facts = shown.map((p) => ({
    k: names.get(p.key)!,
    v:
      p.state === 'new'
        ? s.t('egress.map.fact.new')
        : p.state === 'never'
          ? s.t('egress.map.fact.never')
          : often(p.connections, s),
  }));
  const more = a.count - shown.length;
  if (more > 0) facts.push({ k: s.t('egress.map.place.more', { n: more }, more), v: '' });
  const own = s.side === 'servers' && (a.kind === 'agent' || a.kind === 'updates');
  return {
    id: `app ${a.id}`,
    kick: capitalWhere(appSub(a, s), a),
    tone: 'muted',
    close: true,
    head: appName(a, s),
    text: s.t(
      a.kind === 'updates' ? 'egress.map.app.textMany' : 'egress.map.app.text',
      { n: a.count },
      a.count,
    ),
    facts,
    steps: [],
    acts:
      a.page && !own
        ? [{ act: 'page', name: s.t('egress.map.act.page', { who: appName(a, s) }), main: true }]
        : more > 0
          ? [{ act: 'seat-list', name: s.t('egress.map.act.list'), main: true }]
          : [],
    answers: false,
  };
}
/** "On 3 servers"; a project's or namespace's name stays as it is written. */
const capitalWhere = (sub: string, a: EgressApp) =>
  a.page?.composeProject !== undefined || a.page?.namespace !== undefined ? sub : capital(sub);

function oneOffPanel(a: EgressApp, m: EgressMap, s: Speaker): Panel {
  const r = a.runs!;
  // In the middle of a line: "your server, SSH", and a name as it is written.
  const names = new Map(m.right.map((p) => [p.key, inLine(p, s)]));
  const tried = a.places.filter((p) => names.has(p.key)).map((p) => names.get(p.key)!);
  const short = r.longestMs < 60_000 ? 'minute' : 'ten';
  return {
    id: `app ${a.id}`,
    kick: s.t('egress.map.oneOff.kick'),
    tone: 'muted',
    close: true,
    head: s.t(sided(s, 'oneOff.head'), { n: whole(r.count) }, r.count),
    text:
      r.count === 1
        ? s.t('egress.map.oneOff.textOne')
        : s.t(r.images.length > 1 ? 'egress.map.oneOff.textImages' : 'egress.map.oneOff.text', {
            time: s.t(`egress.map.oneOff.${short}`),
          }),
    facts: [
      ...(r.images.length
        ? [
            {
              k: s.t('egress.map.fact.image', {}, r.images.length),
              v: listed(r.images.map(imageShort), r.images.length, s.t),
            },
          ]
        : []),
      { k: s.t('egress.map.fact.last'), v: agoOf(r.last, s) },
      ...(r.on.length ? [{ k: s.t(sided(s, 'fact.on')), v: listed(r.on, r.on.length, s.t) }] : []),
      { k: s.t('egress.map.fact.tried'), v: listed(tried, Math.max(a.count, tried.length), s.t) },
    ],
    steps: [],
    acts: [
      {
        act: 'seat-list',
        name:
          r.count === 1
            ? s.t('egress.map.act.list')
            : s.t('egress.map.act.showAll', { n: whole(r.count) }),
      },
    ],
    answers: false,
  };
}

function morePanel(m: EgressMap, pick: { side: 'left' | 'right' }, s: Speaker): Panel | null {
  const right = pick.side === 'right';
  const p = m.right.find((x) => x.kind === 'more');
  const a = m.left.find((x) => x.kind === 'more');
  const seat = right ? p : a;
  if (!seat) return null;
  const fresh = seat.new;
  return {
    id: `more ${pick.side}`,
    kick: fresh ? s.t('egress.map.ask.kick') : s.t('egress.map.all.kick'),
    tone: fresh ? 'amber' : 'green',
    close: true,
    head: right ? placeName(p!, s) : appName(a!, s),
    text: s.t(
      right
        ? fresh
          ? 'egress.map.more.placesNew'
          : 'egress.map.more.places'
        : fresh
          ? 'egress.map.more.appsNew'
          : 'egress.map.more.apps',
    ),
    facts:
      right && p
        ? [
            { k: sentOf(s, 'sent'), v: size(p.sent) },
            { k: sentOf(s, 'received'), v: size(p.received) },
          ]
        : [],
    steps: [],
    acts: [{ act: 'list', name: s.t('egress.map.act.list'), main: true }],
    answers: false,
  };
}

/** Nothing is pressed and nothing is asked. */
function calmPanel(m: EgressMap, s: Speaker): Panel {
  const facts = [{ k: s.t('egress.map.fact.places'), v: whole(m.totals.places) }];
  if (m.most)
    facts.push({
      k: s.t('egress.map.fact.most'),
      v: s.t('egress.map.fact.mostTo', {
        place: placeNameOfKey(m, m.most, s),
        size: size(m.most.sent),
      }),
    });
  const base = { close: false, steps: [], answers: false };
  if (learns(m)) {
    if (m.learning.learning)
      facts.push({ k: s.t('egress.map.fact.ready'), v: dayShort(Date.parse(m.learning.until)) });
    return {
      ...base,
      id: 'learning',
      kick: s.t('egress.map.learn.kick'),
      tone: 'muted',
      head: s.t('egress.map.learn.head'),
      text: s.t('egress.map.learn.text'),
      facts,
      acts: [],
    };
  }
  if (m.waiting)
    return {
      ...base,
      id: 'week',
      kick: s.t('egress.map.week.kick'),
      tone: 'amber',
      head: s.t('egress.map.week.head', { n: m.waiting }, m.waiting),
      text: s.t('egress.map.week.text', { n: m.waiting }, m.waiting),
      facts,
      acts: [{ act: 'week', name: s.t('egress.map.week.act'), main: true }],
    };
  const learned = Math.floor((s.now - Date.parse(m.learning.since)) / 86_400_000);
  if (learned > 0)
    facts.push({
      k: s.t('egress.map.fact.learned'),
      v: s.t('egress.map.daysLong', { n: learned }, learned),
    });
  return {
    ...base,
    id: 'all',
    kick: s.t('egress.map.all.kick'),
    tone: 'green',
    head: s.t('egress.map.all.head'),
    text: s.t('egress.map.all.text'),
    facts,
    acts: [],
  };
}
const placeNameOfKey = (m: EgressMap, x: { key: string; name: string }, s: Speaker) => {
  const p = m.right.find((y) => y.key === x.key);
  return p ? placeName(p, s) : x.name;
};

/** The question the page asks by itself, when nothing is pressed. */
export const firstQuestion = (m: EgressMap): EgressQuestion | null =>
  learns(m) ? null : (m.questions[0] ?? null);

/** The box beside the map: what is pressed, else the first question, else that all is known. */
export function panelOf(m: EgressMap, pick: Pressed, no: boolean, s: Speaker): Panel {
  const ask = pick ? null : firstQuestion(m);
  if (pick?.id === 'more') return morePanel(m, pick, s) ?? calmPanel(m, s);
  if (ask) return no ? notOursPanel(ask, s) : questionPanel(m, ask, 0, s, false);
  if (!pick) return calmPanel(m, s);
  if (pick.side === 'left') {
    const a = m.left.find((x) => x.id === pick.id);
    if (!a) return calmPanel(m, s);
    return a.kind === 'one_off' && a.runs ? oneOffPanel(a, m, s) : appPanel(a, m, s);
  }
  const i = m.questions.findIndex((q) => q.place === pick.id);
  if (i >= 0)
    return no ? notOursPanel(m.questions[i]!, s) : questionPanel(m, m.questions[i]!, i, s, true);
  const p = m.right.find((x) => x.key === pick.id);
  if (!p) return calmPanel(m, s);
  return p.state === 'never' || p.state === 'shut' || p.state === 'open'
    ? neverPanel(p, s)
    : placePanel(p, s);
}

/** The bars: a place's bytes per day, the highest as high as the box allows. */
export function barsOf(days: EgressPlaceDays['days']): number[] {
  const top = Math.max(...days.map((d) => d.bytes), 0);
  return days.map((d) => (top > 0 ? Math.round((d.bytes / top) * 1000) / 10 : 0));
}

// ------------------------------------------------------------------------------ the picture

export interface Wire {
  key: string;
  d: string;
  state: EgressLine['state'];
  width: number;
  opacity: number;
  light: number;
  seconds: number;
  wait: number;
  stop: { x: number; y: number; fade: number } | null;
}
export interface Seat {
  id: string;
  side: 'left' | 'right';
  name: string;
  sub: string;
  icon: IconName;
  tone: 'plain' | 'known' | 'new' | 'shut' | 'bad';
  top: number;
  fade: number;
  focus: boolean;
  pressed: boolean;
}

/** Everything the map draws, for what is pressed. */
export function sceneOf(m: EgressMap, pick: Pressed, s: Speaker) {
  const ask = pick ? null : firstQuestion(m);
  const focus: Pressed =
    pick ??
    (ask && m.right.some((p) => p.key === ask.place) ? { side: 'right', id: ask.place } : null);
  const at = layout(m.left.length, m.right.length);
  const row = {
    left: new Map(m.left.map((a, i) => [a.id, i])),
    right: new Map(m.right.map((p, i) => [p.key, i])),
  };
  const lit = (l: EgressLine) => !focus || l[focus.side === 'left' ? 'from' : 'to'] === focus.id;
  const near = new Set(m.lines.filter(lit).flatMap((l) => [`left ${l.from}`, `right ${l.to}`]));
  const fade = (side: 'left' | 'right', id: string) =>
    !focus || near.has(`${side} ${id}`) || (focus.side === side && focus.id === id)
      ? 1
      : pick
        ? 0.5
        : 0.85;
  const nth = new Map<string, number>();
  const wires = m.lines.map((l): Wire => {
    const i = row.right.get(l.to) ?? 0;
    const k = nth.get(l.to) ?? 0;
    nth.set(l.to, k + 1);
    const cut = l.state === 'never' || l.state === 'shut';
    const on = lit(l);
    const c = curve(at.left(row.left.get(l.from) ?? 0), at.right(i), cut ? STOP_AT : 1);
    return {
      key: `${l.from} ${l.to}`,
      d: c.d,
      state: l.state,
      width: 1.5 + l.weight * 1.4,
      opacity: on ? (focus ? 0.42 : 0.26) : pick ? 0.07 : 0.17,
      light: cut ? 0 : on ? 1 : pick ? 0 : 0.4,
      seconds: Math.round((2.1 - l.weight * 0.3) * 10) / 10,
      wait: -Math.round(((i * 0.37 + k * 0.6) % 1.3) * 100) / 100,
      stop: cut ? { x: c.end[0], y: c.end[1], fade: on ? 1 : pick ? 0.15 : 0.6 } : null,
    };
  });
  const seat = (side: 'left' | 'right', id: string, i: number) => ({
    id,
    side,
    top: Math.round((at[side](i) - SEAT / 2) * 100) / 100,
    fade: fade(side, id),
    pressed: samePick(pick, { side, id }),
  });
  const quiet = learns(m);
  const seats: Seat[] = [
    ...m.left.map((a, i) => ({
      ...seat('left', a.id, i),
      name: appName(a, s),
      sub: appSub(a, s),
      icon: appIcon(a),
      tone: 'plain' as const,
      focus: !!pick && samePick(pick, { side: 'left', id: a.id }),
    })),
    ...m.right.map((p, i) => ({
      ...seat('right', p.key, i),
      name: placeName(p, s),
      sub: placeSub(p, s),
      icon: placeIcon(p),
      tone:
        p.state === 'open'
          ? ('bad' as const)
          : p.state === 'never' || p.state === 'shut'
            ? ('shut' as const)
            : p.state === 'new' && !quiet
              ? ('new' as const)
              : ('known' as const),
      focus: samePick(focus, { side: 'right', id: p.key }),
    })),
  ];
  return { height: at.height, wires, seats };
}

/** The map as sentences, for who can't see it: each app with its places, in the map's order. */
export function sentencesOf(m: EgressMap, s: Speaker): string[] {
  const places = new Map(m.right.map((p) => [p.key, p]));
  return m.left.map((a) => {
    const its = m.lines
      .filter((l) => l.from === a.id)
      .map((l) => {
        const p = places.get(l.to)!;
        return s.t('egress.map.sr.place', { name: placeName(p, s), sub: placeSub(p, s) });
      });
    return s.t('egress.map.sr.app', {
      who: capitalName(appName(a, s), [a.kind === 'app' ? a.name : ''], s),
      places: listed(its, its.length, s.t, 99),
    });
  });
}
