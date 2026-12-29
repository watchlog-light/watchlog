// SPDX-License-Identifier: AGPL-3.0-only
// Containers (SPEC §4.20, ADR-360): each machine a large hexagon, each pod or container a small one
// inside, and how far somebody would get from the pressed one. What runs where comes from the
// inventory, what a container may do from what the checks looked at, and who talks to whom from
// the service map. One that nobody could look at is never drawn as fine, and a finding that no
// hexagon can stand for stays a row below. Pure functions, as in securityScenes.ts.
import type { KubePod, SecurityAnswer, SecurityContainers, ServiceMap } from '@watchlog/api-types';
import type { SecurityFinding } from '@watchlog/security-words';
import type { SceneShape } from '@/composables/useCardSize';
import type { Row, Speaker } from './security';
import { only, type Fact, type SceneDetail } from './securityScenes';

export type Power = SecurityContainers['items'][number]['powers'][number];
type Skipped = NonNullable<SecurityContainers['items'][number]['skipped']>;

/** What the tab reads when it is opened. */
export interface Runs {
  looked: SecurityContainers;
  /** Kubernetes: the pods, with their nodes. */
  pods?: KubePod[];
  /** Servers: every running container, with its image and its service in a Compose file. */
  containers?: { server: string; name: string; image?: string; service?: string }[];
  /** null: there is no map here. */
  map: ServiceMap | null;
}

/** How far somebody inside gets, as far as anybody knows. */
export type Reach =
  | 'cluster' // everything
  | 'machine' // all of its machine
  | 'network' // the machine's own network
  | 'root' // root, inside this one
  | 'one' // only this one
  | 'skipped' // not judged: the cluster's own, a driver, WatchLog
  | 'unknown' // nobody could look
  | 'theirs'; // somebody is already in it

export interface Cell {
  id: string;
  /** The machine it runs on. */
  home: string;
  /** The container, or the workload of the pod. */
  name: string;
  /** The pod's own name; the container's is its name. */
  pod: string;
  namespace?: string;
  /** What the findings and the map call it: one for every pod of a workload. */
  key: string;
  /** Servers: what it was started from. */
  image?: string;
  service?: string;
  powers: Power[];
  reach: Reach;
  skipped?: Skipped;
  /** The open findings on it, the farthest reaching first. */
  findings: SecurityFinding[];
  /** It had a power when the tab was opened, and somebody took it away since. */
  lost?: boolean;
}
export interface Home {
  name: string;
  cells: Cell[];
}
export interface ReachScene {
  side: SecurityAnswer['side'];
  /** Every machine something runs on. */
  homes: Home[];
  /** One for each risky container or workload, the farthest reaching first. */
  risky: Cell[];
  /** One without anything beside its own, for "An ordinary pod". */
  ordinary: Cell | null;
  cells: Map<string, Cell>;
  /** Who talks to whom, by `key`, both ways. */
  talks: Map<string, Set<string>>;
}

const POWER: Record<string, Power> = {
  container_privileged: 'privileged',
  container_docker_socket: 'socket',
  container_host_disk: 'disk',
  pod_host_network: 'network',
  container_root: 'root',
};
const FARTHEST: Power[] = ['privileged', 'socket', 'disk', 'network', 'root'];
const RANK: Reach[] = [
  'theirs',
  'cluster',
  'machine',
  'network',
  'root',
  'one',
  'skipped',
  'unknown',
];
const FAR: ReadonlySet<Power> = new Set(['privileged', 'socket', 'disk']);

const strongest = (powers: Power[]) => FARTHEST.find((p) => powers.includes(p));

/** What a finding is about, by the keys the cells have. */
function keysOf(f: SecurityFinding): string[] {
  const x = f.facts as Record<string, unknown> & {
    workloads?: { kind?: string; name: string }[];
  };
  const its = x.workloads ?? (x.name ? [{ kind: x.kind as string, name: x.name as string }] : []);
  return its.map((w) =>
    x.namespace
      ? `${String(x.namespace)}/${w.kind ?? 'Pod'}/${w.name}`
      : `${String(x.node)}/${w.name}`,
  );
}

/** The container or pod somebody is in, by a sign of a break-in; null for a sign about no such. */
function theirsAt(f: SecurityFinding): string | null {
  const x = f.facts as Record<string, unknown>;
  if (f.level !== 'break-in') return null;
  if (x.namespace && x.kind && x.name)
    return `${String(x.namespace)}/${String(x.kind)}/${String(x.name)}`;
  return x.kind === 'container' && x.node && x.name ? `${String(x.node)}/${String(x.name)}` : null;
}

const DONE = new Set(['Succeeded', 'Failed']);

/** `had`: what was risky since the tab was opened, by `key`, so that a power taken away shows. */
export function reachOf(
  a: SecurityAnswer,
  { looked, pods, containers, map }: Runs,
  had: ReadonlySet<string> = new Set(),
): ReachScene {
  const items = new Map(
    looked.items.map((i) => [
      i.namespace === undefined ? `${i.node}/${i.name}` : `${i.namespace}/${i.kind}/${i.name}`,
      i,
    ]),
  );
  const machines = new Map(looked.machines.map((m) => [m.node, m]));
  const about = new Map<string, SecurityFinding[]>();
  const theirs = new Set<string>();
  for (const f of a.findings as SecurityFinding[]) {
    const at = theirsAt(f);
    if (at) theirs.add(at);
    if (POWER[f.code]) for (const k of keysOf(f)) about.set(k, [...(about.get(k) ?? []), f]);
  }
  const kubernetes = a.side === 'kubernetes';
  const made = new Map((containers ?? []).map((c) => [`${c.server}/${c.name}`, c]));
  /** Whether the checks looked at a server's containers: then they named every one. */
  const looksAt = (node: string) => machines.has(node) && !machines.get(node)!.blind;
  const running: Omit<Cell, 'powers' | 'reach' | 'skipped' | 'findings'>[] = kubernetes
    ? (pods ?? [])
        .filter((p) => p.node && !DONE.has(p.phase ?? ''))
        .map((p) => {
          const kind = p.workloadKind ?? 'Pod';
          const name = p.workload ?? p.name;
          return {
            id: `${p.namespace}/${p.name}`,
            home: p.node!,
            name,
            pod: p.name,
            namespace: p.namespace,
            key: `${p.namespace}/${kind}/${name}`,
          };
        })
    : [
        ...looked.items.map((i) => ({ server: i.node!, name: i.name })),
        // What runs on a server nobody could look at is still there.
        ...(containers ?? []).filter(
          (c) => !items.has(`${c.server}/${c.name}`) && !looksAt(c.server),
        ),
      ].map(({ server, name }) => {
        const key = `${server}/${name}`;
        const { image, service } = made.get(key) ?? {};
        return {
          id: key,
          home: server,
          name,
          pod: name,
          key,
          ...(image ? { image } : {}),
          ...(service ? { service } : {}),
        };
      });
  const cells = running.map((r): Cell => {
    const i = items.get(r.key);
    const m = machines.get(r.home);
    const powers = i?.powers ?? [];
    const findings = (about.get(r.key) ?? []).sort(
      (x, y) => FARTHEST.indexOf(POWER[x.code]!) - FARTHEST.indexOf(POWER[y.code]!),
    );
    // Every one of its powers was asked for: on a node, whether it is root by the node's agent.
    const seen = !!i && !m?.blind && !(kubernetes && looked.blind);
    const most = strongest(powers);
    const reach: Reach = theirs.has(r.key)
      ? 'theirs'
      : most && FAR.has(most)
        ? m?.controls
          ? 'cluster'
          : 'machine'
        : most === 'network' || most === 'root'
          ? most
          : i?.skipped
            ? 'skipped'
            : seen
              ? 'one'
              : 'unknown';
    const lost = had.has(r.key) && !findings.length && !powers.length && reach === 'one';
    return {
      ...r,
      powers,
      reach,
      findings,
      ...(i?.skipped ? { skipped: i.skipped } : {}),
      ...(lost ? { lost } : {}),
    };
  });
  const risk = (c: Cell) => c.reach === 'theirs' || c.findings.length > 0;
  const power = (c: Cell) => FARTHEST.indexOf(strongest(c.powers) ?? 'root');
  const byRisk = (x: Cell, y: Cell) =>
    Number(risk(y)) - Number(risk(x)) ||
    RANK.indexOf(x.reach) - RANK.indexOf(y.reach) ||
    Number(risk(x)) * (power(x) - power(y)) ||
    x.name.localeCompare(y.name) ||
    x.id.localeCompare(y.id);
  cells.sort(byRisk);
  const homes = new Map<string, Cell[]>();
  for (const c of cells) homes.set(c.home, [...(homes.get(c.home) ?? []), c]);
  const risky = new Map<string, Cell>();
  for (const c of cells) if ((risk(c) || c.lost) && !risky.has(c.key)) risky.set(c.key, c);
  // Each stays where it was until the tab is left, as a door does; somebody inside comes first.
  const order = [...had];
  const place = (c: Cell) =>
    c.reach === 'theirs' ? -1 : had.has(c.key) ? order.indexOf(c.key) : order.length;
  const known = new Map(cells.map((c) => [c.key, c] as const));
  return {
    side: a.side,
    homes: [...homes]
      .map(([name, its]) => ({ name, cells: its }))
      .sort((x, y) => x.name.localeCompare(y.name, 'en', { numeric: true })),
    risky: [...risky.values()].sort((x, y) => place(x) - place(y)),
    ordinary:
      cells.find((c) => c.reach === 'one' && !risk(c) && !c.lost) ??
      cells.find((c) => c.reach === 'unknown' && !risk(c)) ??
      null,
    cells: new Map(cells.map((c) => [c.id, c])),
    talks: talksOf(map, known, kubernetes),
  };
}

/** The connections the map really saw between what is drawn here. */
function talksOf(
  map: ServiceMap | null,
  known: Map<string, Cell>,
  kubernetes: boolean,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!map) return out;
  // The map knows a container by its name alone: one name on two servers could be either.
  const byName = new Map<string, string | null>();
  if (!kubernetes)
    for (const c of known.values()) byName.set(c.name, byName.has(c.name) ? null : c.key);
  const keyOf = (id: string) => {
    if (kubernetes) return id.startsWith('w:') && known.has(id.slice(2)) ? id.slice(2) : null;
    return id.startsWith('c:') ? (byName.get(id.slice(2)) ?? null) : null;
  };
  const add = (x: string, y: string) => out.set(x, (out.get(x) ?? new Set<string>()).add(y));
  for (const e of map.edges) {
    const from = keyOf(e.source);
    const to = keyOf(e.target);
    if (!from || !to || from === to) continue;
    add(from, to);
    add(to, from);
  }
  return out;
}

/** Whether the scene holds everything a row is about; else the row stays below it. */
export function standsFor(scene: ReachScene, row: Row): boolean {
  const drawn = new Set(scene.risky.map((c) => c.key));
  return row.findings.every((f) => {
    if (!POWER[f.code]) return false;
    const keys = keysOf(f);
    // A finding about very many names only some of them.
    const of = Number((f.facts as { n?: number }).n ?? keys.length);
    return !!keys.length && of <= keys.length && keys.every((k) => drawn.has(k));
  });
}

// ---- where the hexagons stand ----

export interface PlacedCell {
  cell: Cell;
  x: number;
  y: number;
  r: number;
}
export interface PlacedHome {
  home: Home;
  /** Its name, cut in the middle where it is too long. */
  name: string;
  ring: string;
  x: number;
  y: number;
  /** Where its name stands. */
  label: number;
  cells: PlacedCell[];
  /** How many more run there than fit, and where that stands. */
  more: { n: number; x: number; y: number } | null;
}
export interface ReachPicture {
  /** Where the picture begins: a small one leaves out the empty sides. */
  left: number;
  width: number;
  height: number;
  homes: PlacedHome[];
  /** The machines that aren't drawn. */
  rest: Home[];
}

/** The six corners of a hexagon that stands on one of them. */
export const hexagon = (x: number, y: number, r: number): string =>
  Array.from({ length: 6 }, (_, i) => {
    const t = Math.PI / 6 + (i * Math.PI) / 3;
    return `${(x + Math.cos(t) * r).toFixed(1)},${(y + Math.sin(t) * r).toFixed(1)}`;
  }).join(' ');

/** The places in a honeycomb, from the middle outwards; the first 19 are the drawing's own. */
const SPOTS: [number, number][] = [
  [0, 0],
  [1, 0],
  [0.5, 1],
  [-0.5, 1],
  [-1, 0],
  [-0.5, -1],
  [0.5, -1],
  [2, 0],
  [1.5, 1],
  [1, 2],
  [0, 2],
  [-1, 2],
  [-1.5, 1],
  [-2, 0],
  [-1.5, -1],
  [-1, -2],
  [0, -2],
  [1, -2],
  [1.5, -1],
];
for (let ring = 3; ring <= 5; ring++) {
  const steps: [number, number][] = [
    [-0.5, 1],
    [-1, 0],
    [-0.5, -1],
    [0.5, -1],
    [1, 0],
    [0.5, 1],
  ];
  let [x, y] = [ring, 0];
  for (const [dx, dy] of steps)
    for (let i = 0; i < ring; i++) {
      SPOTS.push([x, y]);
      x += dx;
      y += dy;
    }
}
const spotsIn = (rings: number) => 1 + 3 * rings * (rings + 1);

/** Machines drawn at once, the risky ones first (the rest are counted in words). */
export const MOST_HOMES = 7;
const MOST_SMALL = 5;

interface Layout {
  r: number;
  at: [number, number][];
  height: number;
}
function layoutOf(n: number, tall: boolean): Layout {
  if (tall) {
    if (n === 1) return { r: 170, at: [[180, 174]], height: 350 };
    const r = 92;
    const w = r * 1.732 + 10;
    const [l, m, e] = [180 - w / 2, 180, 180 + w / 2];
    const rows: [number, number][] = [
      [l, 98],
      [e, 98],
      ...(n === 4
        ? ([
            [l, 290],
            [e, 290],
          ] as [number, number][])
        : ([[m, 248]] as [number, number][])),
      [l, 398],
      [e, 398],
    ];
    const at = n === 4 ? rows.slice(0, 4) : rows.slice(0, n);
    return { r, at, height: Math.max(...at.map(([, y]) => y)) + r + 6 };
  }
  const row = (r: number, count: number, y: number, shift = 0): [number, number][] => {
    const w = r * 1.732 + 14;
    return Array.from({ length: count }, (_, i) => [400 + (i - (count - 1) / 2) * w + shift, y]);
  };
  if (n === 1) return { r: 205, at: [[400, 211]], height: 422 };
  if (n === 2) return { r: 176, at: row(176, 2, 182), height: 364 };
  if (n === 3) return { r: 146, at: row(146, 3, 152), height: 304 };
  if (n === 7) return { r: 106, at: [...row(105, 4, 112), ...row(105, 3, 284)], height: 396 };
  // Two rows, the lower one between the places of the upper.
  const r = 113;
  const half = (r * 1.732 + 14) / 4;
  const top = Math.ceil(n / 2);
  const even = n % 2 === 0 ? half : 0;
  return {
    r,
    at: [...row(r, top, 122, -even), ...row(r, n - top, 304, even)],
    height: 426,
  };
}

/** The end of a name tells machines apart as often as its start: cut from the middle. */
export function shortened(name: string, most: number): string {
  if (name.length <= most) return name;
  const end = Math.floor((most - 1) / 2);
  return `${name.slice(0, most - 1 - end)}…${name.slice(name.length - end)}`;
}

/**
 * A machine's name in the top of its hexagon, cut before it touches the sides. "control-plane" is
 * the longest that stands there whole in a small one.
 */
const nameIn = (name: string, r: number) =>
  name.length <= 'control-plane'.length
    ? name
    : shortened(name, Math.floor((2 * (r * 0.32 - 10) * 1.732 - 5) / 7.2));

export function pictureOf(scene: ReachScene, shape: SceneShape): ReachPicture {
  const tall = shape === 'tall';
  const most = shape === 'wide' ? MOST_HOMES : MOST_SMALL;
  let homes = scene.homes;
  if (homes.length > most) {
    const drawn = new Set(
      [...homes]
        .map((h) => ({
          h,
          risk: h.cells.filter((c) => c.findings.length || c.reach === 'theirs').length,
          reach: Math.min(...h.cells.map((c) => RANK.indexOf(c.reach))),
        }))
        .sort((x, y) => Number(!!y.risk) - Number(!!x.risk) || x.reach - y.reach || y.risk - x.risk)
        .slice(0, most)
        .map((x) => x.h),
    );
    homes = homes.filter((h) => drawn.has(h));
  }
  const { r, at, height } = layoutOf(homes.length || 1, tall);
  // As many rings as the fullest machine needs, while a hexagon can still be pressed.
  const least = tall ? 22 : 26;
  const pitchFor = (rings: number) =>
    Math.min((r * 0.75) / (rings + 0.5), (tall ? 40 : 48) * (rings === 1 ? 1.5 : 1));
  const need = Math.max(1, ...homes.map((h) => h.cells.length));
  // Few of them on few machines stand there larger.
  let rings = homes.length < 4 && need <= spotsIn(1) ? 1 : 2;
  while (rings < 5 && spotsIn(rings) < need && pitchFor(rings + 1) >= least) rings++;
  const room = spotsIn(rings);
  const pitch = rings === 2 && homes.length > 3 ? r * 0.3 : pitchFor(rings);
  const full = tall ? 360 : 800;
  // As large as on a wide card, or as large as they fit.
  const reach = Math.max(...at.map(([x]) => Math.abs(x - full / 2))) + r * 0.866 + 6;
  const width = shape === 'mid' ? Math.min(full, Math.max(600, 2 * reach)) : full;
  return {
    left: (full - width) / 2,
    width,
    height,
    rest: scene.homes.filter((h) => !homes.includes(h)),
    homes: homes.map((home, i) => {
      const [x, y] = at[i]!;
      const over = home.cells.length > room;
      const shown = over ? room - 1 : home.cells.length;
      const n = over ? room : shown;
      const middle = (k: 0 | 1) => {
        const v = SPOTS.slice(0, n).map((s) => s[k]);
        return (Math.min(...v) + Math.max(...v)) / 2;
      };
      const [mx, my] = [middle(0), middle(1)];
      const spot = (k: number) => ({
        x: x + (SPOTS[k]![0] - mx) * pitch,
        y: y + r * 0.13 + (SPOTS[k]![1] - my) * pitch * 0.866,
      });
      return {
        home,
        name: nameIn(home.name, r),
        ring: hexagon(x, y, r),
        x,
        y,
        label: y - r * 0.68,
        cells: home.cells.slice(0, shown).map((cell, k) => ({ cell, ...spot(k), r: pitch * 0.49 })),
        more: over ? { n: home.cells.length - shown, ...spot(shown) } : null,
      };
    }),
  };
}

/** "43 more nodes, nothing risky"; without the second half where somebody couldn't look. */
export function restSay(s: Speaker, scene: ReachScene, rest: Home[], looked: SecurityContainers) {
  if (!rest.length) return '';
  const n = rest.length;
  const all = s.page(`scene.containers.rest.${scene.side}`, { n });
  const risky = rest.filter((h) =>
    h.cells.some((c) => c.findings.length || c.reach === 'theirs'),
  ).length;
  if (risky) return s.page('scene.containers.restRisky', { rest: all, n: risky });
  const blind = new Set(looked.machines.flatMap((m) => (m.blind ? [m.node] : [])));
  return looked.blind || rest.some((h) => blind.has(h.name))
    ? all
    : s.page(`scene.containers.restClear.${scene.side}`, { n });
}

// ---- what the picture says ----

/** The headline: how far somebody in the pressed one gets. */
export function reachHead(s: Speaker, scene: ReachScene, cell: Cell): string {
  const page = (key: string, values?: Record<string, unknown>) =>
    s.page(`scene.containers.${key}`, values);
  switch (cell.reach) {
    case 'cluster':
      return page('cluster');
    case 'machine':
      return page('machine', { name: cell.home });
    case 'network':
      return page('network', { name: cell.home });
    case 'skipped':
      return page('skipped');
    case 'theirs':
      return page('theirs');
    case 'root':
    case 'one':
    case 'unknown':
      return page(`${cell.reach}.${scene.side}`);
  }
}

/** "backup:2.4": an image without its registry and its digest. */
const imageName = (image: string) => image.replace(/@sha256:.*$/, '').replace(/^.*\//, '');

/** The side box for the pressed one: what it may do, and how to take that away. */
export function reachDetail(
  s: Speaker,
  a: SecurityAnswer,
  scene: ReachScene,
  cell: Cell,
): SceneDetail {
  const page = (key: string, values: Record<string, unknown> = {}, n?: number) =>
    s.page(`scene.containers.${key}`, { name: cell.name, home: cell.home, ...values }, n);
  const side = (key: string, values: Record<string, unknown> = {}) =>
    s.page(`scene.side.${key}`, values);
  const most = strongest(cell.powers);
  const home = scene.homes.find((h) => h.name === cell.home);
  const n = cell.reach === 'machine' ? (home?.cells.length ?? 1) : 1;
  const others = [...(scene.talks.get(cell.key) ?? [])];
  const kinds = scene.side === 'kubernetes' ? 'pods' : 'containers';
  const nameOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);
  const where: Fact[] = [
    { k: side('runsOn'), x: cell.home },
    ...(cell.namespace ? [{ k: side('namespace'), x: cell.namespace }] : []),
    ...(cell.image ? [{ k: side('image'), x: imageName(cell.image) }] : []),
  ];
  const talks: Fact[] =
    others.length && cell.reach !== 'cluster'
      ? [
          {
            // What it reaches on top of what it would control.
            k: page(cell.powers.length ? 'talksToo' : 'talks'),
            x:
              others.length === 1
                ? nameOf(others[0]!)
                : side(kinds, {
                    n: [...scene.cells.values()].filter((c) => others.includes(c.key)).length,
                  }),
          },
        ]
      : [];
  const controls: Fact = {
    k: page('controls'),
    x: cell.reach === 'cluster' ? page('everything') : side(kinds, { n }),
  };
  const id = `${cell.id} ${cell.reach}`;
  if (cell.reach === 'theirs') {
    const f = (a.findings as SecurityAnswer['findings']).find(
      (x) => x.attack && theirsAt(x as unknown as SecurityFinding) === cell.key,
    );
    return {
      id,
      head: page('theirsHead'),
      say: page('theirsSay'),
      rows: [...where, ...talks],
      ...(f?.attack ? { jump: page('theirsShow'), attack: f.attack } : {}),
    };
  }
  if (most) {
    const f = cell.findings[0];
    // A finding can be about many; here it is about the pressed one.
    const its = f && {
      ...f,
      facts: {
        ...f.facts,
        ...(cell.service ? { service: cell.service } : {}),
        ...(Array.isArray(f.facts.workloads)
          ? {
              n: 1,
              workloads: (f.facts.workloads as { name: string }[]).filter(
                (w) => w.name === cell.name,
              ),
            }
          : {}),
      },
    };
    const row = its && only(a, [its]);
    const gets = page(
      `gets.${cell.reach === 'cluster' || cell.reach === 'machine' ? `${cell.reach}.${scene.side}` : cell.reach}`,
    );
    return {
      id,
      head: page(`has.${most === 'socket' ? `socket.${scene.side}` : most}`),
      say: f ? gets : `${gets} ${page('purposeSay')}`,
      rows: [
        ...where,
        { k: page('why'), x: page(`whys.${most}`) },
        ...(cell.reach === 'root' || cell.reach === 'network' ? [] : [controls]),
        ...talks,
      ],
      ...(row ? { row, ask: side('howTake') } : {}),
      // "It's on purpose" is said of the whole finding, so of all it is about.
      ...(row && Number(f!.facts.n ?? 1) > 1 ? { shared: Number(f!.facts.n) } : {}),
    };
  }
  if (cell.reach === 'skipped')
    return {
      id,
      head: page('skipHead'),
      say: page(`skip.${cell.skipped!}`, { machine: s.say({ key: `machine.${scene.side}` }) }),
      rows: [...where, ...talks],
    };
  if (cell.reach === 'unknown')
    return { id, head: page('couldnt'), say: page('couldntSay'), rows: [...where, ...talks] };
  if (cell.lost)
    return {
      id,
      head: page('lost'),
      say: page('lostSay'),
      rows: [...where, controls, ...talks],
      good: true,
    };
  // What a pod's service account may do is reported by nobody, so a pod is never called harmless.
  return scene.side === 'kubernetes'
    ? { id, head: page('noExtra'), say: page('noExtraSay'), rows: [...where, ...talks] }
    : {
        id,
        head: page('own'),
        say: page('ownSay'),
        rows: [...where, controls, ...talks],
        good: true,
      };
}

/** How a small one is drawn: green only where the checks saw everything it may do. */
export type Look = 'ok' | 'risk' | 'theirs' | 'unknown';
export const lookOf = (scene: ReachScene, c: Cell): Look =>
  c.reach === 'theirs'
    ? 'theirs'
    : c.findings.length
      ? 'risk'
      : scene.side === 'servers' && c.reach !== 'unknown' && c.reach !== 'skipped'
        ? 'ok'
        : 'unknown';
