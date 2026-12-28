// SPDX-License-Identifier: AGPL-3.0-only
import type { SecurityFinding, SecuritySide } from '../index.js';

/** Findings with every fact a check can have, one of each kind it makes, on a side. */
export declare function samples(side: SecuritySide, name: string): SecurityFinding[];
