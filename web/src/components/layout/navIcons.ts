// SPDX-License-Identifier: AGPL-3.0-only
import { createLucideIcon, House } from '@lucide/vue';

// The scope's icons (1.15.0), each used by nothing else in the app, so it always means the same
// thing: Vitals is a cell, a circle with its nucleus (drawn on lucide's grid and stroke, as
// lucide has no cell); Everything, the switcher's all-scope, is a house.
export const VitalsIcon = createLucideIcon('watchlog-vitals', [
  ['circle', { cx: '12', cy: '12', r: '10' }],
  ['circle', { cx: '12', cy: '12', r: '3' }],
  ['path', { d: 'M7.5 8h.01' }],
  ['path', { d: 'M16.5 15.5h.01' }],
  ['path', { d: 'M16 7.5h.01' }],
]);

export const EverythingIcon = House;
