// SPDX-License-Identifier: AGPL-3.0-only
// Nginx's page on one scroll (1.6, ADR-252; the designs NginxNew and NginxDrawer), as a
// definition on the shared shell: 01 where requests go (site → upstream), 02 the URLs worst
// first beside 03 why it fails, 04 everything else as cards. Its words are in ./en.json; its
// data is the backend's tab `page` (backend/src/modules/integrations/pages/nginx-page.ts).
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import { definePage, type PageData, type Translate } from '../types';

const N = 'appPage.nginx';

/** An upstream as the flow names it (a socket by what listens there, 1.6.1). */
const upstreamNode = (id: string, page: PageData) =>
  page.panel('sankey')?.right.find((n) => n.id === id);

/** "610 requests a second · 11% 5xx · p95 840 ms · 3 servers", from the item's own tiles. */
function drawerSub(panels: Panel[], t: Translate): string {
  const tiles = (panels.find((p) => p.kind === 'stat') as PanelOf<'stat'> | undefined)?.tiles ?? [];
  const get = (k: string) => tiles.find((x) => x.id === k)?.value;
  const parts: string[] = [];
  const rps = get('rps');
  if (typeof rps === 'number')
    parts.push(
      t(`${N}.drawer.rps`, {
        n: rps >= 10 ? Math.round(rps).toLocaleString('en') : Math.round(rps * 10) / 10,
      }),
    );
  const r5 = get('5xx');
  if (typeof r5 === 'number' && r5 > 0)
    parts.push(t(`${N}.drawer.r5`, { pct: Math.round(r5 * 1000) / 10 }));
  const p95 = get('p95');
  if (typeof p95 === 'number')
    parts.push(
      t(`${N}.drawer.p95`, {
        v: p95 >= 1 ? `${Math.round(p95 * 10) / 10} s` : `${Math.round(p95 * 1000)} ms`,
      }),
    );
  const servers = (panels.find((p) => p.kind === 'cards') as PanelOf<'cards'> | undefined)?.items
    .length;
  if (servers) parts.push(t(`${N}.drawer.servers`, { n: servers }, servers));
  return parts.join(' · ');
}

export default definePage({
  type: 'nginx',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, right: `${N}.flowRight` },
      open: { left: 'site', right: 'upstream' },
      ribbonKey: `${N}.flowRibbon`,
      failedKey: `${N}.flowFailed`,
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'urls',
          titleKey: `${N}.urls`,
          subKey: `${N}.urlsSub`,
          item: 'pattern',
          all: 'urls',
          noneKey: `${N}.urlsNone`,
        },
        { kind: 'causes', id: 'causes', titleKey: `${N}.causes`, subKey: `${N}.causesSub` },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: 'appPage.elseSub' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-urls', labelKey: `${N}.urls` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-clients', labelKey: `${N}.clients` },
    { id: 'card-nginx', labelKey: `${N}.itself` },
  ],
  items: {
    site: { eyebrowKey: 'integrations.nginx.item.site', alertKey: `${N}.alertOn.site` },
    pattern: {
      eyebrowKey: 'integrations.nginx.item.pattern',
      alertKey: `${N}.alertOn.pattern`,
      // "GET /catalog/{id}": the drawer's title is the path, the method is in the rows.
      title: (id) => {
        const sp = id.indexOf(' ');
        return sp > 0 ? id.slice(sp + 1) : id;
      },
    },
    upstream: {
      eyebrowKey: 'integrations.nginx.item.upstream',
      alertKey: `${N}.alertOn.upstream`,
      title: (id, page) => upstreamNode(id, page)?.name ?? id,
      path: (id, page) => upstreamNode(id, page)?.sub ?? null,
    },
    client: { eyebrowKey: 'integrations.nginx.item.client', alertKey: `${N}.alertOn.client` },
  },
  drawerSub,
});
