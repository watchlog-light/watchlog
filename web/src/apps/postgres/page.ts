// SPDX-License-Identifier: AGPL-3.0-only
// PostgreSQL's page on one scroll (1.7, ADR-254), as a definition on the shared shell: 01 who
// uses what (services → tables by their share of the database's time), 02 the queries worst
// first beside 03 why it is slow, 04 everything else as cards. Its words are in ./en.json; its
// data is the backend's tab `page` (backend/src/modules/integrations/pages/postgres-page.ts).
import { dbDrawerSub, dbItems } from '../db/items';
import { definePage } from '../types';

const N = 'appPage.postgres';

export default definePage({
  type: 'postgres',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, right: `${N}.flowRight` },
      open: { left: 'client', right: 'table' },
      ribbonKey: `${N}.flowRibbon`,
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'statements',
          titleKey: `${N}.queries`,
          subKey: `${N}.queriesSub`,
          item: 'statement',
          all: 'queries',
          noneKey: `${N}.queriesNone`,
        },
        { kind: 'causes', id: 'causes', titleKey: `${N}.causes`, subKey: `${N}.causesSub` },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: `${N}.elseSub` },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-statements', labelKey: `${N}.queries` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-connections', labelKey: `${N}.connections` },
    { id: 'card-replication', labelKey: `${N}.replication` },
    { id: 'card-storage', labelKey: `${N}.storage` },
  ],
  items: dbItems(N),
  drawerSub: dbDrawerSub(N),
});
