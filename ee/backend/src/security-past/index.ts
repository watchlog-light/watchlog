// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// Past attacks (Pro, SPEC §4.20, ADR-358): what each break-in of the last 30 days was, from its
// first minute to its last, for a cluster or a server fleet. The core opens, keeps and ends the
// incidents and forgets them after 30 days for every plan; here they are read back, and the
// dashboard's part of it (ee/web/security) replays them.
import type { EeBackendModule } from '../../../../backend/src/ee-contract.js';
import { FEATURE, registerPastAttacks } from './routes.js';

export const securityPast: EeBackendModule = {
  name: 'security-past',
  feature: FEATURE,
  async register(api, host) {
    registerPastAttacks(api, host);
  },
};
