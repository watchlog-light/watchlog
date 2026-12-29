// SPDX-License-Identifier: AGPL-3.0-only
import type { AttackItem } from '../index.js';

export declare const STRANGER: string;
export declare function serverAttack(): AttackItem[];
export declare function clusterAttack(): AttackItem[];
export declare function guessedLogin(): AttackItem[];
