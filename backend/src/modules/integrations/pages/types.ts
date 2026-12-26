// SPDX-License-Identifier: AGPL-3.0-only
// The service page's contract (ADR-135): an integration describes its tabs and panels;
// the backend fills each panel with data; the web draws it by kind. Titles, labels and
// notes are i18n keys (integrations.<type>.…); names from the service are data.
import type { Database } from '../../../db/index.js';
import type { ClusterScope, VictoriaQueryClient } from '../../../lib/victoria.js';
import type { ApplicationRow, CollectorRow } from '../service.js';

/** The web's units (web/src/lib/units.ts). */
export type Unit =
  'ratio' | 'bytes' | 'bytes_per_second' | 'cores' | 'load' | 'count' | 'seconds' | 'per_second';

export type Severity = 'ok' | 'info' | 'warning' | 'critical';
export type Point = [number, number | null];
export type Text = { key: string; values?: Record<string, string | number | null> };

interface Base {
  /** Stable within its tab. */
  id: string;
  /** An i18n key (integrations.<type>.panels.<id>). */
  title: string;
  /** Columns of the two-column grid. */
  span: 1 | 2;
  /** needs_permission: a privilege or setting is missing (ADR-134); empty: no data yet. */
  state: 'ok' | 'empty' | 'needs_permission' | 'error';
  /** What is missing and how to fix it, for needs_permission. */
  missing?: Text;
  /** A short note beside the title ("top 100 of 340 tables"). */
  note?: Text;
  /**
   * Two panels side by side in one row (1.1.1): a 380 px column ('side') and the rest ('main'),
   * e.g. RabbitMQ's health checks and the queues that need a look.
   */
  layout?: 'side' | 'main';
  /** A link in the header to the tab with the whole list (1.4: "All shapes →"). */
  more?: { key: string; tab: string };
}

/** A link on a panel (1.1.0): a workload or container page, a queue's page, a tab, the docs. */
export type Link =
  | { kind: 'workload' | 'container'; id: string; name: string }
  | { kind: 'queue'; vhost: string; queue: string; name: string }
  | { kind: 'tab'; tab: string; filter?: string; name: string }
  | { kind: 'docs'; href: string; name: string }
  /** A database's statement page (1.2): its queryid or digest. */
  | { kind: 'statement'; id: string; name: string }
  /** A database's table page (1.2): "db/schema.table" or "db/table". */
  | { kind: 'table'; id: string; name: string }
  /** Another item page at its own address (1.4: Redis's prefix, command, stream group). */
  | { kind: 'item'; tab: string; id: string; name: string }
  /** Another monitored application's page (1.6.1: the PHP-FPM behind a socket). */
  | { kind: 'application'; id: string; name: string };

export interface SeriesPanel extends Base {
  kind: 'line' | 'stack';
  unit: Unit;
  /** Events drawn as vertical lines (a consumer OOM-killed), unix seconds. */
  markers?: { at: number; text: Text; severity?: Severity }[];
  /** The usual range of the first series (What changed's statistics), drawn as a band. */
  band?: { low: Point[]; high: Point[] };
  /** Said in one line instead of the chart when every point in the range is zero (1.1.1). */
  zeroKey?: string;
  /** A period can be chosen on it (1.2, the Waits tab): the lists below follow it. */
  select?: boolean;
  series: {
    /** A name from the service (a member, a queue), or a key for WatchLog's own words. */
    name?: string;
    nameKey?: string;
    points: Point[];
    /** A limit drawn dashed (max_connections, maxmemory). */
    dashed?: boolean;
    severity?: Severity;
  }[];
}
export interface BarsPanel extends Base {
  kind: 'bars';
  unit: Unit;
  items: { label: string; value: number; severity?: Severity }[];
}
export interface HistPanel extends Base {
  kind: 'hist';
  /** Share of the total, 0–1, per bucket; its count when known (1.4.3: shown above the bar). */
  buckets: { label: string; share: number; count?: number }[];
}
export interface GaugePanel extends Base {
  kind: 'gauge';
  items: {
    label?: string;
    labelKey?: string;
    value: number;
    max: number;
    unit: Unit;
    /** Where the bar turns warning, as a share of max (default 0.8). */
    warnAt?: number;
    note?: Text;
  }[];
}
export interface HeatPanel extends Base {
  kind: 'heat';
  unit: Unit;
  /** Hourly values over the last 7 days; the web buckets them by its local day and hour. */
  points: Point[];
}
export interface TablePanel extends Base {
  kind: 'table';
  /** Column header keys. */
  columns: string[];
  /** Columns whose cells are unix seconds, shown as the viewer's clock time (1.2: "since"). */
  clock?: number[];
  /** A row may open a page (1.2: a table's, a statement's). */
  rows: { cells: (string | number | null)[]; severity?: Severity; link?: Link }[];
}
export interface StatPanel extends Base {
  kind: 'stat';
  tiles: {
    id: string;
    labelKey: string;
    value: string | number | null;
    unit?: Unit;
    sub?: Text;
    severity?: Severity;
  }[];
}
/** RabbitMQ's message flow (1.1.0): publishers → exchanges → queues → consumers. */
export interface FlowPanel extends Base {
  kind: 'flow';
  columns: {
    id: string;
    /** "Publishers · {n} services" */
    title: Text;
    value: number | null;
    unit: Unit;
    /** A word after the value ("ready", "in"); WatchLog's words. */
    valueKey?: string;
    severity?: Severity;
    rows: {
      name: string;
      nameKey?: string;
      value: number | null;
      unit: Unit;
      /** A word instead of the value ("gone 14:02"). */
      text?: Text;
      severity?: Severity;
      link?: Link;
    }[];
    /** The rate into the next column (/s); none after the last. */
    next?: number | null;
    /** Words instead of a rate between this column and the next (1.2: "86 of 200"). */
    nextText?: Text;
  }[];
}

/** Pass/fail checks (RabbitMQ's health checks). */
export interface ChecksPanel extends Base {
  kind: 'checks';
  items: {
    id: string;
    labelKey: string;
    state: 'pass' | 'warn' | 'fail';
    value: Text;
    /** Where a failed check is explained or fixed. */
    link?: Link;
  }[];
}

/** One queue's row (RabbitMQ's Queues tab and its Overview). */
export interface QueueRow {
  vhost: string;
  queue: string;
  /** "orders", or "billing/orders" outside the default vhost. */
  name: string;
  type: 'classic' | 'quorum' | 'stream' | null;
  ready: number;
  unacked: number;
  /** Published into it, and delivered from it, per second (5 min). */
  in: number | null;
  out: number | null;
  consumers: number | null;
  /** Consumer utilisation, 0–1 (the share of time the queue could deliver at once). */
  busy: number | null;
  /** ready ÷ (out − in) when positive; otherwise why it doesn't drain. */
  drain: { state: 'eta'; seconds: number } | { state: 'growing' | 'never' | 'empty' | 'stream' };
  severity?: Severity;
}
export interface QueuesPanel extends Base {
  kind: 'queues';
  rows: QueueRow[];
  /** The whole table (sort, search, "no consumers") or a short list with a link to it. */
  full: boolean;
  /** How many queues there are in all (the short list's "All 42 queues →"). */
  total: number;
}

/** A workload that connects to a service (RabbitMQ's Clients tab). */
export interface ClientsPanel extends Base {
  kind: 'clients';
  rows: {
    name: string;
    link?: Link;
    /** "shop · Deployment", "web-01 · container", or WatchLog's words. */
    where: Text;
    /** Connections opened in the last 24 hours. */
    connections: number;
    /** Bytes a second each way, now (5 min). */
    sends: number | null;
    receives: number | null;
    /** A guess from the traffic's direction, shown only when one way clearly dominates. */
    mostly: 'publishes' | 'consumes' | null;
    state: Text;
    severity?: Severity;
  }[];
}

/** Each node of a cluster against its limits (RabbitMQ's Nodes tab). */
export interface NodesPanel extends Base {
  kind: 'nodes';
  items: {
    name: string;
    version: string | null;
    uptime: number | null;
    connections: number | null;
    /** Queue leaders on it; null where the version doesn't say (3.13). */
    leaders: number | null;
    /** It doesn't answer: why (the collector's words). */
    down?: string;
    severity?: Severity;
    limits: {
      labelKey: string;
      value: number;
      max: number;
      unit: Unit;
      /** Free disk counts down to its limit, so a short bar is the bad one. */
      inverse?: boolean;
    }[];
  }[];
}

/** What happened around something, oldest first (a queue's page). */
export interface TimelinePanel extends Base {
  kind: 'timeline';
  events: { at: number; text: Text; sourceKey: string; severity?: Severity; link?: Link }[];
}

/** Facts as label and value (a queue's page). */
export interface FactsPanel extends Base {
  kind: 'facts';
  rows: { labelKey: string; value: string | number | null; unit?: Unit; text?: Text }[];
}

/** The probable cause in words, with what it links to and what it can't know. */
export interface CausePanel extends Base {
  kind: 'cause';
  text: Text | null;
  caveat: Text;
  links: Link[];
}

/** The alerts on one queue, and the ones a user can add from its page. */
export interface QueueAlertsPanel extends Base {
  kind: 'queue_alerts';
  vhost: string;
  queue: string;
  rules: { id: string; name: string; state: 'firing' | 'quiet' | 'off' }[];
  presets: {
    key: string;
    nameKey: string;
    metric: string;
    op: '>' | '<';
    value: number;
    forSeconds: number;
    severity: 'warning' | 'critical';
  }[];
}

/** One statement's row (1.2): what it costs, who sends it, a hint. */
export interface StatementRow {
  id: string;
  /** The normalised text, or "queryid 123" / "digest abc" when query text is off. */
  text: string;
  /** Calls a second, the mean time (s) now and as usual, rows per call. */
  calls: number | null;
  mean: number | null;
  usual: number | null;
  rows: number | null;
  /** Its share of the database's time, or of its active sessions on the Waits tab. */
  share: number | null;
  /** The client that sent most of it, only when one clearly dominates. */
  sentBy: { name: string; share: number; link?: Link } | null;
  /** "probably missing an index on shop.events", "5× slower since 14:00". */
  hint?: Text;
  severity?: Severity;
}
export interface StatementsPanel extends Base {
  kind: 'statements';
  rows: StatementRow[];
  /** What share means: of the time spent ('time') or of the active sessions ('waits'). */
  shareOf: 'time' | 'waits';
  full: boolean;
  total: number;
  /** The text and rows columns' words, where "statement" and "rows" don't fit (1.4: MongoDB). */
  words?: { text: string; rows: string };
}
/** Who blocks whom (1.2): pre-order, the root blocker first, each with its depth. */
export interface TreePanel extends Base {
  kind: 'tree';
  nodes: {
    id: string;
    depth: number;
    /** The client: a workload, a container, an address or an application name. */
    name: string;
    link?: Link;
    /** "idle in transaction", "waiting on a lock". */
    state: Text;
    /** Seconds in this state, and the transaction's age (null when unknown). */
    seconds: number;
    xact: number | null;
    query: string | null;
    severity?: Severity;
  }[];
}
/** A statement's or a table's own alerts (1.2), and the ones a user can add in one click. */
export interface ScopedAlertsPanel extends Base {
  kind: 'scoped_alerts';
  scope: {
    statement?: string;
    table?: string;
    /** Nginx (1.5): a site, URL pattern or upstream. */
    nginx?: { site?: string; pattern?: string; upstream?: string };
  };
  rules: { id: string; name: string; state: 'firing' | 'quiet' | 'off' }[];
  presets: {
    key: string;
    nameKey: string;
    metric: string;
    op: '>' | '<';
    value: number;
    forSeconds: number;
    severity: 'warning' | 'critical';
  }[];
}

/** Items side by side, each with its rows (1.5: an upstream's servers). */
export interface CardsPanel extends Base {
  kind: 'cards';
  items: {
    name: string;
    /** "web-02 · checkout-api, pm2 process 1", or WatchLog's words. */
    sub?: Text;
    link?: Link;
    /** "Answering", "Refusing connections". */
    state: Text;
    severity?: Severity;
    rows: {
      labelKey: string;
      value: string | number | null;
      unit?: Unit;
      text?: Text;
      severity?: Severity;
    }[];
  }[];
}

/** Text to copy (1.5: the log_format line and the reload command). */
export interface CodePanel extends Base {
  kind: 'code';
  /** One line above the code ("Add them once…"). */
  lead?: Text;
  code: string;
  /** One line below it ("WatchLog never changes…"). */
  foot?: Text;
  /** A setting on the side, with a link to change it (1.5: client addresses). */
  setting?: { labelKey: string; value: Text; link?: { href: string; key: string } }[];
}

// The application page (1.6, ADR-252): one scroll instead of tabs, drawn by the shared
// components (hero, traffic chart, flow, state rows, causes, summary cards). Nginx first; since
// 1.7 every application is one definition on the same shell (docs/dev/application-page.md).

/** A tone the page's colours come from (the --page-* tokens). */
export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'grey' | 'empty';

/** The status at the top: one sentence, its cause, four numbers. */
export interface HeroPanel extends Base {
  kind: 'hero';
  /** ok: the calm panel; warning or critical: the tinted one. */
  severity: Severity;
  sentence: Text;
  /** When the trouble began (unix seconds), when the page knows it: "since 12:35 · 5 min". */
  since?: number;
  /** The cause in a line or two; a value named `name` is drawn bold, `at` as a clock time. */
  cause?: Text[];
  /** The section "See what broke" scrolls to. */
  target?: string;
  /** The workload behind the cause ("Open checkout-api"). */
  open?: Link;
  /**
   * On the healthy line (1.24.0, ADR-325): the newest resolved alert of this Application, "Last
   * problem: <its headline>, 2 h ago, for 20 min", linking to the alert. None kept: absent.
   */
  last?: {
    /** The alert's id, for its page. */
    alert: string;
    /** The headline its cause was stored with (causes.headline.<code>), or null: `name` then. */
    headline: { code: string; facts: Record<string, string | number | null> } | null;
    /** Its rule's name. */
    name: string;
    /** When it resolved (unix seconds) and how long it fired (seconds). */
    endedAt: number;
    for: number;
  };
  numbers: {
    id: string;
    labelKey: string;
    /** "usually 110" after the label. */
    sub?: Text;
    value: number | null;
    unit: Unit;
    /** "8 / 9": the whole it is a part of. */
    of?: number | null;
    severity?: Severity;
  }[];
}

/**
 * The page's large chart with its views (Status, Latency, …): series drawn as stacked areas
 * or lines, the changes on it as pills; dragging on it zooms every section below.
 */
export interface ChartPanel extends Base {
  kind: 'chart';
  views: {
    id: string;
    titleKey: string;
    unit: Unit;
    /** The tooltip's total: the sum of the stacked series, named by this key. */
    totalKey?: string;
    /** Said instead of the chart when the view has no data (what to set up). */
    emptyKey?: string;
    series: {
      id: string;
      /** WatchLog's words for the series ("Answered fine"); or `name`. */
      nameKey?: string;
      /** A name from the data, drawn as it is (a queue, a consumer group, a pool). */
      name?: string;
      tone: Tone;
      points: Point[];
      /** Stacked areas from the bottom, in order; else a line. */
      stacked?: boolean;
      /** The first stacked series gets a gradient fill (answered fine). */
      gradient?: boolean;
      /** A line on its own scale (Status's p95), with its unit. */
      right?: Unit;
    }[];
  }[];
  /**
   * Changes drawn on the chart as pills: a rollout, a reload, or any other event the
   * application records (a member lost, a failover); red when warning or critical, except a
   * reload.
   */
  markers: { at: number; kind: 'rollout' | 'reload' | 'event'; text: Text; severity?: Severity }[];
}

export interface SankeyNode {
  id: string;
  /** A name from the service, or nameKey for WatchLog's words ("answered by Nginx"). */
  name: string;
  nameKey?: string;
  value: number;
  /** The one-line state under the name. */
  text: Text;
  severity?: Severity;
  /** Grey: not a backend (Nginx itself, everything else). */
  muted?: boolean;
  link?: Link;
  /** Said in muted text after the name (a socket's path, 1.6.1). */
  sub?: string;
  /** The application that listens there, when it is monitored (1.6.1). */
  app?: Link;
}

/**
 * Who uses what: from each source on the left to what answers it on the right (Nginx: site →
 * upstream), ribbons as wide as their value; with a middle column, three (publishers → queues →
 * consumers). Node ids are unique across the columns; a link goes from one column to the next.
 */
export interface SankeyPanel extends Base {
  kind: 'sankey';
  unit: Unit;
  left: SankeyNode[];
  /** The middle column of a three-column flow. */
  middle?: SankeyNode[];
  right: SankeyNode[];
  links: { from: string; to: string; value: number; failed: number | null; severity?: Severity }[];
  /**
   * False when there is no honest "who goes where" data (Nginx before 1.6, a version that can't
   * attribute): the columns are drawn as ranked lists, no ribbons.
   */
  pairs: boolean;
}

/** Rows with a state pill, worst first (Nginx's URLs, a database's queries). */
export interface RowsPanel extends Base {
  kind: 'rows';
  rows: {
    id: string;
    /** A short word before the name ("POST"). */
    method?: string;
    name: string;
    /** Said after the name when two rows share it (the site). */
    sub?: string;
    pill: { text: Text; severity?: Severity };
    /** Nginx's two numbers: requests a second and the p95 (coloured by the row's severity). */
    rate?: number | null;
    p95?: number | null;
    /**
     * Instead of rate and p95, up to three numbers in their units ("12/s", "840 ms", "31%");
     * the last is coloured by the row's severity unless it has its own.
     */
    values?: { value: number | null; unit: Unit; severity?: Severity }[];
    severity?: Severity;
    spark?: Point[];
    link?: Link;
  }[];
  /** How many there are in all ("All 100 URL patterns"). */
  total: number;
}

/** Why requests fail: each cause's share, in plain words, with the error log's own phrase. */
export interface CausesPanel extends Base {
  kind: 'causes';
  items: {
    id: string;
    /** 0–1 of the errors in the range. */
    share: number;
    title: Text;
    text: Text;
    /** The error log's words for it ("connect() failed (111)"), WatchLog's i18n key. */
    phrase: string;
    perMinute: number | null;
    /** First seen in the range, unix seconds. */
    since: number | null;
    severity: Severity;
    link?: Link;
  }[];
  /** Said instead when nothing failed. */
  quiet?: Text;
}

/** Small cards for what is healthy, each with one number, one sentence and one bar. */
/** A card's words when its value isn't read: never a unit alone. */
export const NOT_KNOWN = 'integrations.page.notKnown';

/**
 * "Everything else": small cards, a number with its words. Words that count something are
 * written with the number, `{value} [[pool/pools]]`, so the noun follows it. A card without a
 * value (null) has words of their own that say why ("no replicas", "not known").
 */
export interface SummariesPanel extends Base {
  kind: 'summaries';
  cards: {
    id: string;
    titleKey: string;
    value: number | null;
    unit: Unit;
    /** The muted words after the number ("from one address"); alone when `value` is null. */
    words: Text;
    text: Text;
    bar: { share: number; tone: Tone }[];
    legend: { text: Text; tone: Tone }[];
    severity?: Severity;
    /** The view it opens (a tab's id, shown in a drawer). */
    open: string;
  }[];
}

export type Panel =
  | CardsPanel
  | HeroPanel
  | ChartPanel
  | SankeyPanel
  | RowsPanel
  | CausesPanel
  | SummariesPanel
  | CodePanel
  | SeriesPanel
  | BarsPanel
  | HistPanel
  | GaugePanel
  | HeatPanel
  | TablePanel
  | StatPanel
  | FlowPanel
  | ChecksPanel
  | QueuesPanel
  | ClientsPanel
  | NodesPanel
  | TimelinePanel
  | FactsPanel
  | CausePanel
  | QueueAlertsPanel
  | StatementsPanel
  | TreePanel
  | ScopedAlertsPanel;

/** A fact about the service, rendered from its code (integrations.reasons.<code>). */
export interface Reason {
  severity: Severity;
  code: string;
  facts: Record<string, string | number | null>;
  /** Workloads, containers or alerts it points to (ADR-137), for v0.4's probable cause. */
  links?: { kind: 'workload' | 'container' | 'alert'; id: string; name: string }[];
  /**
   * A queue or a consumer group without readers, on a server fleet: the systemd services and
   * process groups that left the broker (ADR-336). Not in `links`: nothing says how they ended.
   */
  lostClients?: LostClient[];
}

/** A systemd service or process group that was connected and isn't now. */
export interface LostClient {
  kind: 'service' | 'process';
  host: string;
  name: string;
}

/** One of the three numbers on the list row. */
export interface KeyMetric {
  id: string;
  labelKey: string;
  value: number | null;
  unit: Unit;
  severity?: Severity;
}

export interface PageContext {
  db: Database;
  vm: VictoriaQueryClient | undefined;
  /** The row's cluster, authorised for the caller's org (ADR-174). */
  scope: ClusterScope;
  row: ApplicationRow;
  collector: CollectorRow | undefined;
  /** Seconds back from now. */
  range: number;
  now: number;
  /** Seconds between points, when not the range's own (one-page.ts's `history`). */
  step?: number;
  /** A sub-page's parameters (1.1.0): RabbitMQ's queue page has `vhost` and `queue`. */
  params?: Record<string, string>;
  /** The org has What changed (Pro): pages may say what is usual for this hour. */
  usual?: boolean;
}

export interface TabDef {
  id: string;
  /** An i18n key. */
  title: string;
  panels(ctx: PageContext): Promise<Panel[]>;
  /** A sub-page with its own address (a queue), not a tab of its own. */
  hidden?: boolean;
  /** The web draws its own view in it ('alerts': the service's alerts). */
  view?: 'alerts';
  /**
   * Chips above the panels that filter every chart and list of the tab (1.5: Nginx's sites,
   * `?site=`); null when there is nothing to choose.
   */
  filter?(ctx: PageContext): Promise<TabFilter | null>;
  /** A number beside the title ("Queues · 42"), when it is cheap to know. */
  count?(ctx: PageContext): Promise<number | null>;
  /** Shown only when this says so (1.4: Redis's Streams tab, when there are streams). */
  onlyWhen?(ctx: PageContext): Promise<boolean>;
}

export interface TabFilter {
  /** The query parameter ("site"). */
  param: string;
  /** "All sites": an i18n key. */
  allKey: string;
  options: { value: string; label: string; severity?: Severity }[];
  /** The chosen value, or null for all. */
  value: string | null;
}

export interface ListContext {
  vm: VictoriaQueryClient;
  /** The cluster of these services, authorised for the caller's org (ADR-174). */
  scope: ClusterScope;
  /** The services of this type in this cluster. */
  ids: string[];
  /** Their rows, for pages whose series are found by target (Nginx's eBPF). */
  rows?: ApplicationRow[];
  now: number;
}

/** A list row's numbers and its 6-hour sparkline. */
export interface RowMetrics {
  keyMetrics: KeyMetric[];
  spark: Point[];
}

export interface IntegrationPage {
  /** 'generic' until the service's own integration lands; the web says so. */
  id: string;
  /**
   * The page on one scroll (1.6, ADR-252): a hidden tab `page` returns its sections (hero,
   * chart, …) and the web draws them with the application's definition
   * (web/src/apps/<type>/page.ts); the other tabs open in drawers.
   */
  onePage?: boolean;
  tabs: TabDef[];
  /** The list rows' numbers, for many services of one cluster at once (one query each). */
  listMetrics(ctx: ListContext): Promise<Map<string, RowMetrics>>;
  /** What WatchLog sees beyond reachability, from the integration's own metrics. */
  reasons(ctx: PageContext): Promise<Reason[]>;
}
