// SPDX-License-Identifier: AGPL-3.0-only
// What the database pages on one scroll share (1.7, ADR-254; the designs MongoNew and the
// notes' AppPostgres and AppMysql): the hero from the page's findings, the chart's views, who
// uses what (services → tables by their share of the database's time), the statements worst
// first, why it is slow (the waits with their reason), and the markers. Each engine's module
// (postgres-page.ts, mysql-page.ts, mongodb-page.ts) reads its data once and hands it here, so
// a number shown twice is the same number. Nothing here reads VictoriaMetrics except the
// helpers at the end, which every engine calls the same way.
import { anyOf } from '../../query/catalog.js';
import type { QuerySeries } from '../../../lib/victoria.js';
import {
  clientOf,
  missingIndex,
  ownersOf,
  tablesIn,
  type ClientName,
  type Engine,
  type StatementFact,
  type StatementStats,
  type TreeSession,
  buildTree,
} from './db-deep.js';
import type { Owner } from './owners.js';
import {
  CHANGE_LOOKBACK_S,
  lastBefore,
  redChanges,
  runStart,
  type Marker as ChartMarker,
} from './changes.js';
import { instant, one, windowOf } from './query.js';
import type {
  CausesPanel,
  HeroPanel,
  Link,
  PageContext,
  Point,
  RowsPanel,
  SankeyNode,
  SankeyPanel,
  Severity,
  Text,
} from './types.js';

export type Marker = ChartMarker;

/** The words of an engine's page: integrations.<type>.page. */
export const wordsOf = (e: Engine) => `integrations.${e.type}.page`;

/** "61%", "<1%". */
export const pct = (x: number) => (x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);

/** "4 min", "1 h 20 min", "40 s". */
export const duration = (s: number) =>
  s >= 3600
    ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`
    : s >= 90
      ? `${Math.round(s / 60)} min`
      : `${Math.round(s)} s`;

/** "1.9 s", "84 ms", "0.6 ms". */
export const ms = (s: number) =>
  s >= 1
    ? `${Math.round(s * 10) / 10} s`
    : s >= 0.01
      ? `${Math.round(s * 1000)} ms`
      : `${Math.round(s * 10_000) / 10} ms`;

/** The last value of a line, or null. */
export const lastPoint = (pts: Point[]): number | null => {
  for (let i = pts.length - 1; i >= 0; i--) if (pts[i]![1] !== null) return pts[i]![1];
  return null;
};

const sevRank = (s: Severity | undefined) =>
  s === 'critical' ? 3 : s === 'warning' ? 2 : s === 'info' ? 1 : 0;

// ---------------------------------------------------------------------------- clients

/**
 * A client by its workload or container, else its address, else its application or user: the
 * name the flow, the hero and the client drawer use, and the drawer's id.
 */
export const clientName = (owners: Map<string, Owner>, addr: string, app?: string): ClientName =>
  clientOf(owners, addr, app);

/** The workload or container link of a client, for "Open …". */
export const workloadLink = (c: ClientName | null | undefined): Link | undefined =>
  c?.link && (c.link.kind === 'workload' || c.link.kind === 'container')
    ? shortLink(c.link)
    : undefined;

/** "Open inventory-sync": a workload's name without the page's namespace. */
const shortLink = (l: Link): Link =>
  l.kind === 'workload' && 'name' in l && typeof l.name === 'string'
    ? ({ ...l, name: short(l.name) } as Link)
    : l;

/** The addresses that are this client (a workload's pods, a container's addresses). */
export function addrsOf(owners: Map<string, Owner>, name: string, known: string[] = []): string[] {
  const out = new Set<string>();
  for (const [addr, o] of owners) if (o.name === name) out.add(addr);
  for (const a of known) if (clientOf(owners, a).name === name) out.add(a);
  if (!out.size) out.add(name);
  return [...out];
}

// ---------------------------------------------------------------------------- the hero

export interface HeroInput {
  e: Engine;
  severity: Severity;
  /** The sentence's key under <words>.hero (e.g. "lock"), and its values. */
  sentence: Text;
  /** When the trouble began (unix seconds). */
  since?: number;
  cause?: Text[];
  target?: string;
  open?: Link;
  numbers: HeroPanel['numbers'];
}

export function heroPanel(h: HeroInput): HeroPanel {
  return {
    id: 'hero',
    title: `${wordsOf(h.e)}.hero.title`,
    kind: 'hero',
    span: 2,
    state: 'ok',
    severity: h.severity,
    sentence: h.sentence,
    ...(h.since !== undefined ? { since: h.since } : {}),
    ...(h.cause?.length ? { cause: h.cause } : {}),
    ...(h.target ? { target: h.target } : {}),
    ...(h.open ? { open: shortLink(h.open) } : {}),
    numbers: h.numbers,
  };
}

// ---------------------------------------------------------------------------- statements

/** The statement's verb and the rest ("UPDATE", "stock SET qty = …"). */
export function verbOf(text: string): { method?: string; name: string } {
  const m = text.match(/^\s*([A-Za-z]+)\s+([\s\S]*)$/);
  if (!m) return { name: text };
  const verb = m[1]!.toUpperCase();
  if (
    !/^(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|CALL|COPY|FIND|AGGR|AGGREGATE|COUNT|DISTINCT|GETMORE|COMMAND|INSERTMANY|UPSERT|REMOVE|FINDANDMODIFY)$/.test(
      verb,
    )
  )
    return { name: text.trim() };
  // A MongoDB shape with no filter is "insert · shop.events": the collection alone.
  const rest = statementText(m[2]!).replace(/^·\s*/, '');
  return { method: verb === 'AGGREGATE' ? 'AGGR' : verb, name: tableFirst(verb, rest) };
}

/**
 * A text cut to `n` characters for a sentence: at the last space before the limit (a token
 * boundary), ending in "…"; whole when it fits.
 */
export function cut(text: string, n = 80): string {
  const t = text.trim();
  if (t.length <= n) return t;
  const head = t.slice(0, n - 1);
  const sp = head.lastIndexOf(' ');
  return `${(sp >= n / 2 ? head.slice(0, sp) : head).replace(/[\s,(]+$/, '')}…`;
}

// Words a "(" follows that are not a function's name: "IN (", "VALUES (", "AND (".
const NOT_CALLS = new Set(
  'IN VALUES AND OR NOT ON AS EXISTS USING WHERE SET BY SELECT FROM JOIN INTO ANY ALL WITH WHEN THEN ELSE CASE'.split(
    ' ',
  ),
);

/**
 * A statement's text as one reads it, whole (a drawer's title). MySQL's digest spaces every
 * token and quotes names (`SELECT TYPE , COUNT ( * ) FROM `shop` . `events``); this joins them
 * back: "SELECT TYPE, COUNT(*) FROM shop.events". A function keeps its "(", a table's column
 * list ("INTO EVENTS (TYPE, …)") keeps its space. A multi-row insert's "/* , ... *\/" goes.
 */
export function statementText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\*[^*]*\*\/\s*/g, ' ')
    .replace(/`/g, '')
    .replace(/ ?([,.)]) ?/g, (_, c: string) => (c === '.' ? '.' : `${c} `))
    .replace(/\( /g, '(')
    .replace(/\b([A-Z_][A-Z0-9_]*) \(/g, (all, w: string, at: number, s: string) =>
      NOT_CALLS.has(w) || /\b(INTO|TABLE|JOIN|FROM|UPDATE) [\w.]*$/.test(s.slice(0, at))
        ? all
        : `${w}(`,
    )
    .replace(/ +\)/g, ')')
    .replace(/\) ([,)])/g, ')$1')
    .replace(/ +/g, ' ')
    .trim();
}

/**
 * The table first, as a row has room for: "INTO orders (…)" → "orders (…)", "FROM x WHERE …" →
 * "x WHERE …", "type, count(*) FROM events WHERE …" → "events WHERE …".
 */
function tableFirst(verb: string, rest: string): string {
  if (verb === 'INSERT' || verb === 'REPLACE') return rest.replace(/^INTO\s+/i, '');
  if (verb === 'DELETE') return rest.replace(/^FROM\s+/i, '');
  if (verb === 'SELECT') {
    const f = rest.match(/\bFROM\s+([`"\w.]+)(.*)$/i);
    if (f) return `${f[1]!.replace(/[`"]/g, '')}${f[2]!.replace(/\s+/g, ' ').trimEnd()}`;
  }
  return rest;
}

export interface StatementState {
  id: string;
  /** Its share of the active sessions waiting on a lock now (0–1). */
  lockShare?: number;
}

/** A row's pill and severity, from the same facts the hint and the causes use. */
export function statementPill(
  e: Engine,
  st: StatementStats | undefined,
  fact: StatementFact | undefined,
  fullScans: Map<string, number>,
  locked: boolean,
): { text: Text; severity?: Severity } {
  const W = wordsOf(e);
  if (locked) return { text: { key: `${W}.pill.lock` }, severity: 'critical' };
  if (st?.slower)
    return {
      text: { key: `${W}.pill.slower`, values: { x: Math.round(st.slower) } },
      severity: 'warning',
    };
  if (missingIndex(e, fact, fullScans)) {
    const per =
      fact && (fact.examined ?? 0) > 0 && (fact.calls ?? 0) > 0
        ? (fact.examined ?? 0) / (fact.calls ?? 1)
        : null;
    return per !== null && e.type !== 'postgres'
      ? { text: { key: `${W}.pill.reads`, values: { n: compact(per) } }, severity: 'warning' }
      : { text: { key: `${W}.pill.noIndex` }, severity: 'info' };
  }
  return { text: { key: `${W}.pill.fine` } };
}

/** "4.1 M", "310 k", "96". */
export function compact(n: number): string {
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10} M`;
  if (n >= 1e3) return `${Math.round(n / 100) / 10} k`;
  return `${Math.round(n)}`;
}

/**
 * The statements, worst first: waiting on a lock, then far slower than usual, then reading
 * far more than they return, then by their share of the time. At most `n`.
 */
export function worstFirst(
  e: Engine,
  ids: string[],
  stats: Map<string, StatementStats>,
  facts: Map<string, StatementFact>,
  fullScans: Map<string, number>,
  locked: Set<string>,
): string[] {
  const rank = (id: string) => {
    const p = statementPill(e, stats.get(id), facts.get(id), fullScans, locked.has(id));
    return sevRank(p.severity);
  };
  return [...ids].sort(
    (a, b) => rank(b) - rank(a) || (stats.get(b)?.share ?? 0) - (stats.get(a)?.share ?? 0),
  );
}

export function rowsPanel(
  e: Engine,
  ids: string[],
  stats: Map<string, StatementStats>,
  facts: Map<string, StatementFact>,
  fullScans: Map<string, number>,
  locked: Set<string>,
  sparks: Map<string, Point[]>,
  total: number,
): RowsPanel {
  const W = wordsOf(e);
  return {
    id: 'statements',
    title: `${W}.queries`,
    kind: 'rows',
    span: 1,
    state: ids.length ? 'ok' : 'empty',
    total,
    // Every statement in a view of its own (the earlier Queries tab).
    ...(total > ids.length
      ? { more: { key: `${W}.queriesAll`, tab: e.type === 'mongodb' ? 'operations' : 'queries' } }
      : {}),
    rows: ids.map((id) => {
      const st = stats.get(id);
      const f = facts.get(id);
      const pill = statementPill(e, st, f, fullScans, locked.has(id));
      const { method, name } = verbOf(f?.text ?? `${e.stmt} ${id}`);
      return {
        id,
        ...(method ? { method } : {}),
        name,
        pill,
        values: [
          { value: st ? st.calls : null, unit: 'per_second' as const },
          { value: st?.mean ?? null, unit: 'seconds' as const },
        ],
        ...(pill.severity && pill.severity !== 'info' ? { severity: pill.severity } : {}),
        spark: sparks.get(id) ?? [],
        // The whole statement: the drawer's title (the row shows the table first).
        link: {
          kind: 'item',
          tab: 'statement',
          id,
          name: `${method ? `${method} ` : ''}${statementText(f?.text ?? id).replace(/^[A-Za-z]+\s+/, '')}`.slice(
            0,
            240,
          ),
        } as Link,
      };
    }),
  };
}

// ---------------------------------------------------------------------------- who uses what

export interface FlowInput {
  e: Engine;
  owners: Map<string, Owner>;
  stats: Map<string, StatementStats>;
  facts: Map<string, StatementFact>;
  /** Each statement's client sessions (1 h), by address. */
  sightings: Map<string, Map<string, number>>;
  /** Each statement's tables as the drawer's ids ("db/schema.table"); [] when unknown. */
  tablesOf: (f: StatementFact | undefined) => string[];
  /** A table's name in the flow ("shop.events"). */
  tableName: (id: string) => string;
  /** Connections by client name (the clients' list), and the addresses seen. */
  connections: Map<string, number>;
  /** Clients with a finding: holds the lock others wait on, leaks connections. */
  clientSeverity: Map<string, { severity: Severity; key: string; values?: Text['values'] }>;
  /** Tables with a finding (locked, scanned): its words after the share. */
  tableSeverity: Map<string, { severity: Severity; key: string; values?: Text['values'] }>;
  /** When no pair can be told: the clients and the right column's items, ranked. */
  fallback?: {
    right: { id: string; name: string; value: number; text: Text; link?: Link }[];
    rightKey?: string;
  };
}

const MAX_NODES = 5;
const REST = '__rest';

/**
 * Services → tables by share of the database's time (15 min): a statement's time, split over
 * the clients that send it (their sightings in the last hour) and over the tables it names.
 * When no statement can be paired with a client or a table (query text off, a version
 * without query ids in its sessions), two ranked lists, no ribbons.
 */
export function flowPanel(f: FlowInput): SankeyPanel {
  const W = wordsOf(f.e);
  const total = [...f.stats.values()].reduce((a, s) => a + s.seconds, 0);
  const pairs = new Map<string, number>();
  const leftTime = new Map<string, number>();
  const rightTime = new Map<string, number>();
  let paired = 0;
  for (const st of f.stats.values()) {
    if (st.seconds <= 0) continue;
    const seen = f.sightings.get(st.id);
    const tables = f.tablesOf(f.facts.get(st.id));
    const n = seen ? [...seen.values()].reduce((a, b) => a + b, 0) : 0;
    if (!seen || n <= 0 || !tables.length) continue;
    paired += st.seconds;
    const byClient = new Map<string, number>();
    for (const [addr, k] of seen) {
      const c = clientName(f.owners, addr).name;
      byClient.set(c, (byClient.get(c) ?? 0) + k / n);
    }
    for (const [c, share] of byClient)
      for (const t of tables) {
        const v = (st.seconds * share) / tables.length;
        pairs.set(`${c}\u0000${t}`, (pairs.get(`${c}\u0000${t}`) ?? 0) + v);
        leftTime.set(c, (leftTime.get(c) ?? 0) + v);
        rightTime.set(t, (rightTime.get(t) ?? 0) + v);
      }
  }
  const canPair = total > 0 && paired / total >= 0.2 && pairs.size > 0;
  const clientNode = (name: string, value: number, share: number | null): SankeyNode => {
    const sev = f.clientSeverity.get(name);
    const conns = f.connections.get(name) ?? null;
    const c = [...f.owners.values()].find((o) => o.name === name);
    return {
      id: name,
      name: short(name),
      value,
      text: sev
        ? {
            key: sev.key,
            values: { ...(sev.values ?? {}), pct: share === null ? null : pct(share), n: conns },
          }
        : share !== null
          ? { key: `${W}.flow.client`, values: { pct: pct(share), n: conns } }
          : { key: `${W}.flow.clientConns`, values: { n: conns } },
      ...(sev && sev.severity !== 'info' ? { severity: sev.severity } : {}),
      link: { kind: 'item', tab: 'client', id: name, name },
      ...(c?.id ? { app: { kind: c.kind, id: c.id, name: c.name } as Link } : {}),
    };
  };
  if (!canPair) {
    // Two ranked lists: clients by their connections, and the engine's fallback column.
    const allConns = [...f.connections.values()].reduce((a, b) => a + b, 0);
    const left = [...f.connections]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_NODES)
      .map(([name, n]) => ({
        ...clientNode(name, n, null),
        text: f.clientSeverity.get(name)
          ? {
              key: f.clientSeverity.get(name)!.key,
              values: { ...(f.clientSeverity.get(name)!.values ?? {}), n, pct: null },
            }
          : {
              key: `${W}.flow.clientConns`,
              values: { n, pct: allConns ? pct(n / allConns) : null },
            },
      }));
    const right = (f.fallback?.right ?? []).slice(0, MAX_NODES).map((r) => ({
      id: r.id,
      name: r.name,
      value: r.value,
      text: r.text,
      ...(r.link ? { link: r.link } : {}),
    }));
    return {
      id: 'flow',
      title: `${W}.flow.title`,
      kind: 'sankey',
      span: 2,
      state: left.length || right.length ? 'ok' : 'empty',
      note: { key: f.fallback?.rightKey ?? `${W}.flow.noPairs` },
      unit: 'count',
      left,
      right,
      links: [],
      pairs: false,
    };
  }
  const rank = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
  const leftTop = rank(leftTime)
    .slice(0, MAX_NODES)
    .map(([k]) => k);
  const rightTop = rank(rightTime)
    .slice(0, MAX_NODES)
    .map(([k]) => k);
  const L = (c: string) => (leftTop.includes(c) ? c : REST);
  const R = (t: string) => (rightTop.includes(t) ? t : `${REST}r`);
  const links = new Map<string, number>();
  for (const [k, v] of pairs) {
    const [c, t] = k.split('\u0000') as [string, string];
    const key = `${L(c)}\u0000${R(t)}`;
    links.set(key, (links.get(key) ?? 0) + v);
  }
  const sum = (m: Map<string, number>, keep: string[]) =>
    [...m].filter(([k]) => !keep.includes(k)).reduce((a, [, v]) => a + v, 0);
  const left: SankeyNode[] = leftTop.map((c) =>
    clientNode(c, leftTime.get(c)!, leftTime.get(c)! / total),
  );
  const restL = sum(leftTime, leftTop);
  if (restL > 0)
    left.push({
      id: REST,
      name: '',
      nameKey: `${W}.flow.restLeft`,
      value: restL,
      text: {
        key: `${W}.flow.rest`,
        values: { pct: pct(restL / total), n: leftTime.size - leftTop.length },
      },
      muted: true,
    });
  const right: SankeyNode[] = rightTop.map((t) => {
    const sev = f.tableSeverity.get(t);
    const share = rightTime.get(t)! / total;
    return {
      id: t,
      name: f.tableName(t),
      value: rightTime.get(t)!,
      text: sev
        ? { key: sev.key, values: { ...(sev.values ?? {}), pct: pct(share) } }
        : { key: `${W}.flow.table`, values: { pct: pct(share) } },
      ...(sev && sev.severity !== 'info' ? { severity: sev.severity } : {}),
      link: { kind: 'item', tab: 'table', id: t, name: f.tableName(t) },
    };
  });
  // Time no pair explains (statements without text or senders) joins "everything else".
  const restR = sum(rightTime, rightTop) + Math.max(0, total - paired);
  if (restR > 0) {
    right.push({
      id: `${REST}r`,
      name: '',
      nameKey: `${W}.flow.restRight`,
      value: restR,
      text: { key: `${W}.flow.restTables`, values: { pct: pct(restR / total) } },
      muted: true,
    });
    if (total - paired > 0) {
      // The unexplained time comes from "everything else" on the left too.
      const unexplained = total - paired;
      const restNode = left.find((n) => n.id === REST);
      if (restNode) restNode.value += unexplained;
      else
        left.push({
          id: REST,
          name: '',
          nameKey: `${W}.flow.restLeft`,
          value: unexplained,
          text: { key: `${W}.flow.unknown`, values: { pct: pct(unexplained / total) } },
          muted: true,
        });
      links.set(`${REST}\u0000${REST}r`, (links.get(`${REST}\u0000${REST}r`) ?? 0) + unexplained);
    }
  }
  // Every value as its share of the database's time (0–1).
  for (const n of [...left, ...right]) n.value /= total;
  return {
    id: 'flow',
    title: `${W}.flow.title`,
    kind: 'sankey',
    span: 2,
    state: 'ok',
    unit: 'ratio',
    left,
    right,
    links: [...links].map(([k, raw]) => {
      const v = raw / total;
      const [from, to] = k.split('\u0000') as [string, string];
      const sev = f.tableSeverity.get(to)?.severity;
      const csev = f.clientSeverity.get(from)?.severity;
      const s = sevRank(sev) >= sevRank(csev) ? sev : csev;
      return {
        from,
        to,
        value: v,
        failed: null,
        ...(s && s !== 'info' && f.clientSeverity.has(from) && f.tableSeverity.has(to)
          ? { severity: s }
          : {}),
      };
    }),
    pairs: true,
  };
}

/** "shop/checkout-api" → "checkout-api": the namespace is the page's. */
const short = (name: string) => {
  const i = name.indexOf('/');
  return i > 0 && !/^\d/.test(name) ? name.slice(i + 1) : name;
};

/**
 * The tables a statement names, as the drawer's ids: each name matched against the catalog
 * (its own case, or its last part), else dropped. MySQL's digest writes names in capitals.
 */
export function catalogTables(
  text: string,
  catalog: { id: string; names: string[]; busy?: number }[],
): string[] {
  const out: string[] = [];
  // Two databases with a table of that name: the busier database's (statements don't say
  // which database they ran in).
  const best = (hits: { id: string; busy?: number }[]) =>
    [...hits].sort((a, b) => (b.busy ?? 0) - (a.busy ?? 0))[0];
  for (const t of tablesIn(text)) {
    const k = t.toLowerCase();
    const last = k.split('.').pop()!;
    const exact = catalog.filter((c) => c.names.includes(k));
    const hit = best(exact.length ? exact : catalog.filter((c) => c.names.includes(last)));
    if (hit && !out.includes(hit.id)) out.push(hit.id);
  }
  return out;
}

// ---------------------------------------------------------------------------- the causes

export interface CauseItem {
  id: string;
  share: number;
  title: Text;
  text: Text;
  phrase: string;
  severity: Severity;
  since?: number | null;
  link?: Link;
}

/** Why it is slow: the waits' shares, largest first; one calm line when nothing waits. */
export function causesPanel(e: Engine, items: CauseItem[], quiet?: Text): CausesPanel {
  const W = wordsOf(e);
  const list = items
    .filter((x) => x.share > 0.005)
    .sort((a, b) => {
      // "Everything else" stays last.
      if (a.id === 'other') return 1;
      if (b.id === 'other') return -1;
      return b.share - a.share;
    });
  return {
    id: 'causes',
    title: `${W}.causes`,
    kind: 'causes',
    span: 1,
    state: 'ok',
    items: list.map((x) => ({
      id: x.id,
      share: x.share,
      title: x.title,
      text: x.text,
      phrase: x.phrase,
      perMinute: null,
      since: x.since ?? null,
      severity: x.severity,
      ...(x.link ? { link: x.link } : {}),
    })),
    ...(list.length ? {} : { quiet: quiet ?? { key: `${W}.quiet` } }),
  };
}

// ---------------------------------------------------------------------------- the tree

/** The session at the root of the blocking tree: it blocks others and waits on nobody. */
export function rootOf(sessions: TreeSession[]): TreeSession | null {
  const tree = buildTree(sessions);
  return tree.find((x) => x.depth === 0)?.s ?? null;
}

// ---------------------------------------------------------------------------- markers

/** One change of a client, as it happened: the chart folds repeats (`foldRepeats`). */
export type Change = Marker & { target?: string };

/**
 * Rollouts of the services that use the database, and the change events about them: every one
 * in the window and in the hours before now that a finding's change is looked for (`at`,
 * "Right now"'s now in ms). Red when the change names a client with a finding.
 */
export async function clientMarkers(
  ctx: PageContext,
  e: Engine,
  owners: Map<string, Owner>,
  clients: string[],
  sick: Set<string>,
  at = ctx.now,
): Promise<Change[]> {
  const W = wordsOf(e);
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor(at / 1000);
  // owner id "namespace/Kind/name" → the marker target "Kind/namespace/name".
  const targets = new Map<string, string>();
  for (const o of owners.values()) {
    if (!o.id || !clients.includes(o.name) || o.kind !== 'workload') continue;
    const [ns, kind, ...rest] = o.id.split('/');
    targets.set(`${kind}/${ns}/${rest.join('/')}`, o.name);
  }
  const host = (ctx.row.target as { kind: string; host?: string }).host;
  if (host) targets.set(`Node/${host}`, host);
  if (!targets.size) return [];
  const rows = await ctx.db
    .selectFrom('change_markers')
    .select(['target', 'ts', 'kind', 'details'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('kind', 'in', ['rollout', 'image', 'external'])
    .where('target', 'in', [...targets.keys()])
    .where('ts', '>=', new Date(Math.min(w.start, now - CHANGE_LOOKBACK_S) * 1000))
    .where('ts', '<=', new Date(Math.max(w.end + w.step, now) * 1000))
    .orderBy('ts', 'desc')
    .limit(200)
    .execute();
  return rows
    .map((r): Change => {
      const name = targets.get(r.target)!;
      const t = Math.floor(new Date(r.ts).getTime() / 1000);
      const severity: Severity = sick.has(name) ? 'critical' : 'info';
      const d = (typeof r.details === 'string' ? JSON.parse(r.details) : r.details) as {
        title?: string;
      } | null;
      return r.kind === 'external'
        ? {
            at: t,
            kind: 'event',
            text: { key: `${W}.marker.event`, values: { title: d?.title ?? '', at: t } },
            severity,
            target: r.target,
          }
        : {
            at: t,
            kind: 'rollout',
            text: { key: `${W}.marker.rollout`, values: { name: short(name), at: t } },
            severity,
            target: r.target,
          };
    })
    .sort((a, b) => a.at - b.at);
}

/**
 * The chart's pills. A change rolled out again (the same service, the same title) is one
 * marker at its latest time that names the first, and the service's changes in between fold
 * into it ("changed at 15:51"): the page then shows the change a finding began after, not an
 * earlier copy of it or the fix that came between. The latest time is the latest before the
 * finding began (`named`, 1.26.3): what came after it is a marker of its own, never red,
 * because it can't have caused it.
 */
export function foldRepeats(
  e: Engine,
  all: Change[],
  w: { start: number; end: number; step: number },
  named?: Marker,
): Marker[] {
  const inside = all.filter((m) => m.at >= w.start && m.at <= w.end + w.step);
  if (!named) return foldOne(e, inside, w).slice(-12);
  const until = foldOne(
    e,
    inside.filter((m) => m.at <= named.at),
    w,
  );
  const after = foldOne(
    e,
    inside.filter((m) => m.at > named.at),
    w,
  ).map((m) => (m.severity === 'critical' ? { ...m, severity: 'info' as Severity } : m));
  return [...until.slice(-8), ...after.slice(-4)];
}

function foldOne(e: Engine, changes: Change[], w: { step: number }): Marker[] {
  const W = wordsOf(e);
  // Newest first, as they are folded into the latest.
  const rows = [...changes].sort((a, b) => b.at - a.at);
  const titleOf = (m: Change) => String(m.text.values?.title ?? '');
  const again = (m: Change) => `${m.target}\u0000${titleOf(m)}`;
  const times = new Map<string, number[]>();
  for (const m of rows)
    if (m.kind === 'event') times.set(again(m), [...(times.get(again(m)) ?? []), m.at]);
  // Per service: the spans between a repeated change's first and latest time.
  const spans = new Map<string, { first: number; last: number }[]>();
  for (const [k, ts] of times)
    if (ts.length > 1) {
      const target = k.slice(0, k.indexOf('\u0000'));
      spans.set(target, [
        ...(spans.get(target) ?? []),
        { first: Math.min(...ts), last: Math.max(...ts) },
      ]);
    }
  const folded = (m: Change) =>
    (spans.get(m.target ?? '') ?? []).some((x) => m.at >= x.first && m.at < x.last);
  const out: Marker[] = [];
  const seen = new Set<string>();
  for (const m of rows) {
    if (folded(m)) continue;
    const { target, ...marker } = m;
    const title = titleOf(m);
    const k =
      m.kind === 'event'
        ? again(m)
        : `${m.text.values?.name ?? ''}/${Math.floor(m.at / (w.step * 2))}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const ts = m.kind === 'event' ? (times.get(k) ?? []) : [];
    const first = ts.length > 1 ? Math.min(...ts) : undefined;
    // The latest of the service's other changes between the first time and this one.
    const between = rows.find(
      (x) =>
        x.target === target &&
        first !== undefined &&
        x.at > first &&
        x.at < m.at &&
        !(x.kind === 'event' && titleOf(x) === title),
    )?.at;
    out.push(
      first === undefined
        ? marker
        : {
            ...marker,
            text:
              between !== undefined
                ? {
                    key: `${W}.marker.againAfter`,
                    values: { title, at: m.at, firstAt: first, betweenAt: between },
                  }
                : { key: `${W}.marker.again`, values: { title, at: m.at, firstAt: first } },
          },
    );
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The change a finding began after: the last red rollout or event at or before `began` (the
 * moment the finding began), the culprit's own first; never one after it, and none when the
 * beginning isn't known. The chart's red pill is the same change, so the hero and the pill
 * name one event at one time.
 */
export function changeBefore(
  markers: Marker[],
  began: number | null | undefined,
  who?: string | null,
): Marker | undefined {
  const red = redChanges(markers).filter((m) => !m.text.key.endsWith('.marker.lock'));
  const name = who ? short(who).toLowerCase() : null;
  const says = (m: Marker) =>
    !!name &&
    (String(m.text.values?.name ?? '').toLowerCase() === name ||
      String(m.text.values?.title ?? '')
        .toLowerCase()
        .startsWith(`${name} `));
  return lastBefore(red.filter(says), began) ?? lastBefore(red, began);
}

/**
 * When a client's leak began: the first minute the database's connections went over what they
 * were without most of the client's own (`n` of those open now, the last point) and stayed
 * there. Null when they were already there at the first point.
 */
export function leakStart(points: Point[], n: number): number | null {
  const c = points.findLast((p) => p[1] !== null)?.[1] ?? null;
  if (c === null || !(n > 0)) return null;
  const line = c - 0.9 * n;
  return runStart(
    points.map(([t, v]) => [t, v !== null && v > line ? 1 : 0]),
    1,
  );
}

/**
 * A statement drawer's table of facts reads the drawer's own numbers (the page's one load):
 * calls, mean, usual and share are the subtitle's and the tiles', never a second read at
 * another instant.
 */
export function sameFacts<T extends { id: string; kind: string }>(
  panels: T[],
  st: Pick<StatementStats, 'calls' | 'mean' | 'usual' | 'share'> | undefined,
): T[] {
  const of: Record<string, number | null> = {
    calls: st?.calls ?? null,
    mean: st?.mean ?? null,
    usual: st?.usual ?? null,
    share: st?.share ?? null,
  };
  return panels.map((p) => {
    const rows = (p as { rows?: { labelKey?: string; value?: unknown }[] }).rows;
    if (p.kind !== 'facts' || !rows) return p;
    return {
      ...p,
      rows: rows.map((r) => {
        const k = r.labelKey?.match(/\.statement\.(calls|mean|usual|share)$/)?.[1];
        return k ? { ...r, value: of[k] } : r;
      }),
    };
  });
}

/**
 * A statement drawer's charts under its numbers: the numbers are the last 15 minutes (the
 * row's), a chart's legend is its last point. The mean and calls legends say "now", so the two
 * values name what they are.
 */
export function nowLegends<T extends { id: string; kind: string }>(e: Engine, panels: T[]): T[] {
  const W = wordsOf(e);
  const now: Record<string, string> = {
    mean: `${W}.drawer.meanNow`,
    calls: `${W}.drawer.callsNow`,
  };
  return panels.map((p) => {
    const key = now[p.id];
    const series = (p as { series?: { nameKey?: string }[] }).series;
    if (!key || p.kind !== 'line' || !series?.length) return p;
    return { ...p, series: series.map((x, i) => (i === 0 ? { ...x, nameKey: key } : x)) };
  });
}

// ---------------------------------------------------------------------------- queries

/** Each statement's client sessions over the last hour, by address (one query). */
export async function sightingsOf(
  ctx: PageContext,
  e: Engine,
): Promise<Map<string, Map<string, number>>> {
  const r = await instant(
    ctx,
    `sum by (${e.stmt}, addr) (sum_over_time(${e.m}_statement_client_sessions{${one(ctx.row.id)}}[1h]))`,
  );
  const out = new Map<string, Map<string, number>>();
  for (const x of r) {
    const id = x.labels[e.stmt] ?? '';
    const m = out.get(id) ?? new Map<string, number>();
    m.set(x.labels.addr ?? '', x.points[0]?.[1] ?? 0);
    out.set(id, m);
  }
  return out;
}

/** The statements waiting on a lock now (2 minutes), by their active sessions. */
export async function lockedStatements(ctx: PageContext, e: Engine): Promise<Set<string>> {
  const r = await instant(
    ctx,
    `sum by (${e.stmt}) (max_over_time(${e.m}_statement_active_sessions{${one(ctx.row.id)}, wait="lock"}[2m])) > 0`,
  );
  return new Set(r.map((x) => x.labels[e.stmt] ?? '').filter((x) => x && x !== 'other'));
}

/** Each listed statement's mean time per 5 minutes over the window: the rows' sparklines. */
export async function statementSparks(
  ctx: PageContext,
  e: Engine,
  ids: string[],
): Promise<Map<string, Point[]>> {
  if (!ids.length || !ctx.vm) return new Map();
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const sel = `${one(ctx.row.id)}, ${e.stmt}=~"${anyOf(ids)}"`;
  const step = Math.max(w.step, Math.floor(ctx.range / 24));
  const r: QuerySeries[] = await ctx.vm.queryRange(
    ctx.scope,
    `sum by (${e.stmt}) (rate(${e.m}_statement_seconds_total{${sel}}[5m])) / sum by (${e.stmt}) (rate(${e.m}_statement_calls_total{${sel}}[5m]))`,
    w.start,
    w.end,
    step,
  );
  return new Map(r.map((x) => [x.labels[e.stmt] ?? '', x.points]));
}

export { ownersOf };
