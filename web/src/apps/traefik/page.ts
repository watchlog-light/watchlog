// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's page on one scroll (1.7; the design AppTraefik in the style of NginxNew), as a
// definition on the shared shell: 01 where requests go (host → service; router → service from
// the common log or the metrics), 02 routers worst first beside 03 why it fails, 04 the cards
// (Certificates, Middlewares, Traefik itself, Clients). Its words are in ./en.json; its data is
// the backend's tab `page` (backend/src/modules/integrations/pages/traefik-page.ts).
//
// The item tabs go by the parameters the panels route accepts: a service is `upstream`, a host
// `site`, a router `group` (phases: a shared request asks for `router`).
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import { definePage, type PageData, type Translate } from '../types';

const N = 'appPage.traefik';

/** "cart@file" → "cart". */
const short = (id: string) => id.replace(/@[a-z0-9-]+$/i, '');
const node = (id: string, page: PageData) =>
  page.panel('sankey')?.right.find((n) => n.id === id) ??
  page.panel('sankey')?.left.find((n) => n.id === id);
/** A router in the flow's left column ("router cart@file") opens the host drawer. */
const ROUTER = 'router ';

/** "38 requests a second · 100% 5xx · p95 120 ms", from the item's own tiles. */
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
  return parts.join(' · ');
}

export default definePage({
  type: 'traefik',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, right: `${N}.flowRight` },
      // The left column is hosts (json log) or routers (common log, metrics): each node's own
      // link says which drawer it opens.
      open: { left: 'site', right: 'upstream' },
      ribbonKey: `${N}.flowRibbon`,
      failedKey: `${N}.flowFailed`,
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'routers',
          titleKey: `${N}.routers`,
          subKey: `${N}.routersSub`,
          item: 'group',
          all: 'routers',
          noneKey: `${N}.routersNone`,
        },
        {
          kind: 'causes',
          id: 'causes',
          titleKey: `${N}.causes`,
          subKey: `${N}.causesSub`,
          shortKey: (id) =>
            `integrations.traefik.page.causes.${id.slice(0, id.indexOf(':'))}.short`,
        },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else` },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-routers', labelKey: `${N}.routers` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-certificates', labelKey: `${N}.certificates` },
    { id: 'card-middlewares', labelKey: `${N}.middlewares` },
    { id: 'card-traefik', labelKey: `${N}.itself` },
  ],
  items: {
    upstream: {
      eyebrowKey: 'integrations.traefik.tabs.service',
      title: (id, page) => node(id, page)?.name ?? short(id),
      path: (id) => id,
    },
    group: {
      eyebrowKey: 'integrations.traefik.tabs.router',
      title: (id) => short(id),
      path: (id) => id,
    },
    site: {
      eyebrowKey: 'integrations.traefik.tabs.host',
      title: (id) => (id.startsWith(ROUTER) ? short(id.slice(ROUTER.length)) : id),
    },
  },
  drawerSub,
});
