// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// What Pro adds to the core's Security page (ADR-358): the replay of an attack, dragging its time
// line, and the attacks that are over. The page asks for them by name and only with Pro; past
// attacks come from the backend, which checks again.
import { defineAsyncComponent } from 'vue';
import type { EeWebModule } from '../../../web/src/ee/contract';

export const eeWebModule: EeWebModule = {
  name: 'security',
  feature: 'pro',
  routes: [],
  parts: {
    'security-replay': defineAsyncComponent(() => import('./ReplayButton.vue')),
    'security-scrub': defineAsyncComponent(() => import('./ReplayScrub.vue')),
    'security-past': defineAsyncComponent(() => import('./PastAttacks.vue')),
  },
};
