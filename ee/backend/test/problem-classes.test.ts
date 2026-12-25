// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// The class table (ADR-334) knows every Enterprise rule: a new network rule without a class
// would fall under "works, but slower" unseen.
import { expect, it } from 'vitest';
import { CLASS_OF } from '../../../backend/src/modules/overview/classes.js';
import { kindRules } from '../src/network/alerts-kinds.js';
import { networkRules } from '../src/network/alerts.js';

it('has a class for every network rule', () => {
  const host = {} as Parameters<typeof networkRules>[0];
  const keys = [...networkRules(host), ...kindRules(host)].map((r) => r.key);
  expect(keys.length).toBeGreaterThan(20);
  expect(keys.filter((k) => !CLASS_OF.has(k))).toEqual([]);
});
