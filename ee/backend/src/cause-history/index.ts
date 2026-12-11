// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// "Has this happened before?" (Pro): the probable causes that came back in a cluster or a
// server fleet over the last 30 days. The alert-worker copies each resolved alert's likely
// cause into cause_history (writer.ts); GET /api/v1/cause-history groups them (routes.ts).
import type { EeBackendModule } from '../../../../backend/src/ee-contract.js';
import { FEATURE, registerCauseHistoryRoutes } from './routes.js';
import { startCauseHistory } from './writer.js';

export const causeHistory: EeBackendModule = {
  name: 'cause-history',
  feature: FEATURE,
  async register(api, host) {
    registerCauseHistoryRoutes(api, host);
  },
  async worker(host) {
    startCauseHistory(host);
  },
};
