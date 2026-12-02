// SPDX-License-Identifier: AGPL-3.0-only
// What the database pages (PostgreSQL, MySQL, MongoDB; 1.7, ADR-254) share in their
// definitions: the drawers (a statement or operation shape, a table or collection, a client,
// the blocking tree) and the line under a drawer's title, from the drawer's own numbers.
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import type { ItemDef, PageData, Translate } from '../types';

/** The name the page already shows for an item: its row, its flow node, its cause. */
function shown(page: PageData, tab: string, id: string): string | null {
  const row = page
    .panel('rows')
    ?.rows.find((r) => r.id === id && r.link?.kind === 'item' && r.link.tab === tab);
  // A statement's row shows its table first; its link holds the whole statement, the title.
  if (row && tab === 'statement' && row.link?.kind === 'item' && row.link.name)
    return row.link.name;
  if (row) return row.method ? `${row.method} ${row.name}` : row.name;
  const flow = page.panel('sankey');
  const node = [...(flow?.left ?? []), ...(flow?.right ?? [])].find(
    (n) => n.id === id && n.link?.kind === 'item' && n.link.tab === tab,
  );
  if (node) return node.name;
  const cause = page
    .panel('causes')
    ?.items.find((c) => c.link?.kind === 'item' && c.link.tab === tab && c.link.id === id);
  return cause?.link?.name ?? null;
}

/** The four drawers, in the application's words (`<N>.item.*`, `<N>.alertOn.*`). */
export function dbItems(N: string): Record<string, ItemDef> {
  return {
    statement: {
      eyebrowKey: `${N}.item.statement`,
      alertKey: `${N}.alertOn.statement`,
      title: (id, page) => shown(page, 'statement', id) ?? id,
    },
    table: {
      eyebrowKey: `${N}.item.table`,
      alertKey: `${N}.alertOn.table`,
      title: (id, page) => shown(page, 'table', id) ?? id.slice(id.indexOf('/') + 1),
    },
    client: {
      eyebrowKey: `${N}.item.client`,
      title: (id, page) => shown(page, 'client', id) ?? id.slice(id.indexOf('/') + 1),
    },
    blocking: {
      eyebrowKey: `${N}.item.blocking`,
      title: (id, page) => shown(page, 'blocking', id) ?? id,
    },
  };
}

const ms = (v: number) =>
  v >= 1
    ? `${Math.round(v * 10) / 10} s`
    : v >= 0.01
      ? `${Math.round(v * 1000)} ms`
      : `${Math.round(v * 10_000) / 10} ms`;
const bytes = (b: number) =>
  b >= 2 ** 30
    ? `${(b / 2 ** 30).toFixed(1)} GiB`
    : b >= 2 ** 20
      ? `${Math.round(b / 2 ** 20)} MiB`
      : `${Math.round(b / 2 ** 10)} KiB`;

/** "310 calls a second · 1.9 s a call · 61% of the time", from the drawer's numbers. */
export function dbDrawerSub(N: string) {
  return (panels: Panel[], t: Translate): string => {
    const tiles =
      (panels.find((p) => p.kind === 'stat' && p.id === 'numbers') as PanelOf<'stat'> | undefined)
        ?.tiles ?? [];
    const get = (k: string) => {
      const v = tiles.find((x) => x.id === k)?.value;
      return typeof v === 'number' ? v : null;
    };
    const parts: string[] = [];
    const calls = get('calls');
    if (calls !== null)
      parts.push(
        t(`${N}.drawer.calls`, {
          n: calls >= 10 ? Math.round(calls).toLocaleString('en') : Math.round(calls * 10) / 10,
        }),
      );
    const mean = get('mean');
    if (mean !== null) parts.push(t(`${N}.drawer.mean`, { v: ms(mean) }));
    const conns = get('connections');
    if (conns !== null) parts.push(t(`${N}.drawer.connections`, { n: conns }, conns));
    const waiting = get('waiting');
    if (waiting !== null) parts.push(t(`${N}.drawer.waiting`, { n: waiting }, waiting));
    const size = get('size');
    if (size !== null) parts.push(t(`${N}.drawer.size`, { v: bytes(size) }));
    const share = get('share');
    if (share !== null) parts.push(t(`${N}.drawer.share`, { pct: Math.round(share * 100) }));
    return parts.join(' · ');
  };
}
