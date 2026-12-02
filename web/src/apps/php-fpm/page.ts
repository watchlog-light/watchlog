// SPDX-License-Identifier: AGPL-3.0-only
// PHP-FPM's page on one scroll (1.7; the design AppPhpFpm in the style of NginxNew), as a
// definition on the shared shell: 01 where the work goes (Nginx's URLs or the busy scripts →
// pools → what the workers hold open), 02 slow requests worst first beside 03 why workers are
// busy, 04 the cards (Pools, Memory, Listen queue, Restarts). Its words are in ./en.json; its
// data is the backend's tab `page` (backend/src/modules/integrations/pages/php-fpm-page.ts).
//
// The item tabs are `pool` and `script`: `?open=pool:www`, `?open=script:index.php`.
import { definePage, type PageData } from '../types';

const N = 'appPage.php-fpm';

const node = (id: string, page: PageData) =>
  page.panel('sankey')?.left.find((n) => n.id === id) ??
  page.panel('sankey')?.middle?.find((n) => n.id === id);

export default definePage({
  type: 'php-fpm',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, middle: `${N}.flowMiddle`, right: `${N}.flowRight` },
      // Scripts (or Nginx's URLs) open the script drawer; pools the pool's. What the workers
      // hold open links to its workload or its application.
      open: { left: 'script', middle: 'pool' },
      ribbonKey: `${N}.flowRibbon`,
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'slow',
          titleKey: `${N}.slow`,
          subKey: `${N}.slowSub`,
          item: 'script',
          all: 'slow',
          noneKey: `${N}.slowNone`,
        },
        {
          kind: 'causes',
          id: 'causes',
          titleKey: `${N}.causes`,
          subKey: `${N}.causesSub`,
          shortKey: (id) =>
            `integrations.php-fpm.page.causes.${id.slice(0, id.indexOf(':'))}.short`,
        },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: 'appPage.elseSub' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-slow', labelKey: `${N}.slow` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-pools', labelKey: `${N}.pools` },
    { id: 'card-memory', labelKey: `${N}.memory` },
    { id: 'card-restarts', labelKey: `${N}.restarts` },
  ],
  items: {
    pool: {
      eyebrowKey: 'integrations.php-fpm.tabs.pool',
      title: (id) => id.replace(/^pool /, ''),
    },
    script: {
      eyebrowKey: 'integrations.php-fpm.tabs.script',
      title: (id, page) => node(id, page)?.name ?? id.replace(/^script /, ''),
    },
  },
});
