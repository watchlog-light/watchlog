// SPDX-License-Identifier: AGPL-3.0-only
// An application page as one definition (1.7; the guide: docs/dev/application-page.md). The
// shared shell (components/app-page/AppPage.vue) draws the header, the "Right now" hero, the
// chart with its views, the sticky jump bar, the numbered sections, the drawers, the "All …"
// lists, Setup and "Every view"; a definition says which sections the application has, in
// which order, in which words, and what its drawers are. Its data comes from the backend's
// hidden tab `page` (backend/src/modules/integrations/pages/<type>*.ts).
import type { Panel } from '@watchlog/api-types';
import type { Component } from 'vue';
import type { PanelOf } from '@/lib/panels';

export type Translate = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/** What a definition's functions may read: the page's panels as the backend sent them. */
export interface PageData {
  panels: Panel[];
  /** The first panel of a kind, or the one with this id. */
  panel<K extends Panel['kind']>(kind: K, id?: string): PanelOf<K> | undefined;
}

/**
 * A thing on the page that opens in a drawer of its own (`?open=<tab>:<id>`): the shell loads
 * the backend's hidden tab `<tab>` with `?<tab>=<id>` and draws its panels.
 */
export interface ItemDef {
  /** The small word above the drawer's title ("Upstream"). */
  eyebrowKey: string;
  /** The footer's alert button ("Alert on this upstream"), when the item's panels have alerts. */
  alertKey?: string;
  /** The drawer's title; by default the flow node's or the row's name with this id, else the id. */
  title?: (id: string, page: PageData) => string;
  /** Faint mono words before the subtitle (a socket's path). */
  path?: (id: string, page: PageData) => string | null;
  /** A body of the application's own instead of the shared one (ItemDrawerBody). */
  body?: Component;
}

interface SectionBase {
  /** The section's DOM id is `sec-<id>`, its title's `h-<id>`; the hero's target names it. */
  id: string;
  titleKey: string;
  /** Muted words after the title ("worst first"). */
  subKey?: string;
  /** Muted words on the right ("click a site or a service to open it"). */
  hintKey?: string;
  /** The panel by id, when the page has more than one of its kind. */
  panel?: string;
}

/** Who uses what: ribbons between two or three columns, or ranked lists when `pairs` is false. */
export interface FlowSection extends SectionBase {
  kind: 'flow';
  /** Each column's heading (i18n keys); `middle` only with a three-column flow. */
  columns: { left: string; middle?: string; right: string };
  /** The item tab a node of each column opens (`?open=<tab>:<node id>`). */
  open: { left?: string; middle?: string; right?: string };
  /** A ribbon's words for screen readers: {from}, {to}, {rate}, {pct}. */
  ribbonKey?: string;
  /** The hover's second line when a ribbon carries failures: {pct}. */
  failedKey?: string;
  /** The diagram's label for screen readers. */
  ariaKey?: string;
}

/** Rows with a state pill, worst first; each opens its drawer, "All N …" the whole list. */
export interface RowsSection extends SectionBase {
  kind: 'rows';
  /** The item tab a row opens. */
  item: string;
  /** The view "All N …" opens. */
  all?: string;
  /** Said when there are no rows. */
  noneKey?: string;
}

/** Why it is slow or failing: shares, plain words, the raw evidence in faint mono. */
export interface CausesSection extends SectionBase {
  kind: 'causes';
  /** The short name of a cause in the "everything else" line; default `integrations.<type>.page.causes.<id>.short`. */
  shortKey?: (id: string) => string;
}

/** Summary cards: what is healthy stays small. A card with a critical finding moves up beside the causes. */
export interface CardsSection extends SectionBase {
  kind: 'cards';
}

/** A section of the application's own (its component in web/src/apps/<type>/), with the same header. */
export interface CustomSection extends SectionBase {
  kind: 'custom';
  /** Gets `page` (PageData), `window` and emits `open` (a DrawerRef). */
  component: Component;
}

export type SectionDef = FlowSection | RowsSection | CausesSection | CardsSection | CustomSection;

export interface AppPageDef {
  /** The integration type ('nginx', 'php-fpm'). */
  type: string;
  /** The numbered sections in order; a pair sits side by side on wide screens. */
  sections: (SectionDef | { pair: [SectionDef, SectionDef] })[];
  /** The sticky bar's pills: `sec-<id>` of a section or `card-<id>` of a card. */
  jump: { id: string; labelKey: string }[];
  /** Things that open in drawers of their own, by item tab. */
  items: Record<string, ItemDef>;
  /** The line under an item drawer's title ("610 requests a second · 11% 5xx"), from its panels. */
  drawerSub?: (panels: Panel[], t: Translate) => string;
}

/** One application's definition, checked by the compiler. */
export const definePage = (def: AppPageDef): AppPageDef => def;
