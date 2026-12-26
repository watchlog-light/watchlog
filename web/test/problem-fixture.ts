// SPDX-License-Identifier: AGPL-3.0-only
// One problem as GET /problems sends it, for the tests that need a whole one.
import type { ProblemsItem } from '@/lib/problem-groups';

export const problemItem = (over: Partial<ProblemsItem> = {}): ProblemsItem => {
  const p = {
    id: 'alert:01a1c74f-028f-74f2-8692-f1b4c3e65d7e',
    source: 'alert',
    severity: 'critical',
    type: 'other',
    class: 'broken',
    kind: 'workload',
    about: { name: 'web', where: 'shop', id: null, type: null },
    rule: { id: '01a1c74f-028f-74f2-8692-f1b4c3e65d00', key: null, name: 'A rule' },
    labels: {},
    facts: {},
    title: 'web needs a look',
    why: null,
    since: null,
    alertId: '01a1c74f-028f-74f2-8692-f1b4c3e65d7e',
    object: null,
    related: 0,
    ...over,
  } as ProblemsItem;
  return { ...p, row: over.row ?? p.id };
};
