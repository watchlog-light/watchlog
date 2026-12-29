// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// Every Enterprise backend module (ADR-232); the core's backend/src/ee.ts registers them.
import type { EeBackendModule } from '../../../backend/src/ee-contract.js';
import { causeHistory } from './cause-history/index.js';
import { network } from './network/index.js';
import { securityPast } from './security-past/index.js';

export const modules: EeBackendModule[] = [network, causeHistory, securityPast];
