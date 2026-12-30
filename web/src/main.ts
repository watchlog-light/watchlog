// SPDX-License-Identifier: AGPL-3.0-only
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/main.css';

import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { setReadOnlyHandler, setRestrictedHandler, setUnauthorizedHandler } from './api/client';
import App from './App.vue';
import { createAppI18n } from './i18n';
import { createAppRouter, GATE_ROUTE, gateFor } from './router';
import { useAllClustersStore } from './stores/allClusters';
import { useAuthStore } from './stores/auth';
import { useClustersStore } from './stores/clusters';
import { useStartStore } from './stores/start';
import { useToastStore } from './stores/toast';

const pinia = createPinia();
const auth = () => useAuthStore(pinia);
const router = createAppRouter(
  auth,
  () => useClustersStore(pinia),
  // Pro orgs with two or more clusters and fleets land on All clusters and fleets (ADR-226).
  () => ({
    offered: auth().isCloud || auth().demoMode,
    summary: () => useAllClustersStore(pinia).ensure(),
    start: async () => {
      const a = auth();
      if (!a.isCloud || !a.user || !a.canManage) return null;
      const s = await useStartStore(pinia).ensure();
      return s
        ? { welcome: s.welcome, unstarted: !s.items.website?.done && !s.items.agent.done }
        : null;
    },
  }),
);

// An expired or revoked session sends the user back to sign-in.
setUnauthorizedHandler(() => {
  if (!auth().user) return; // not signed in yet: the router guard handles it
  auth().clear();
  const current = router.currentRoute.value;
  if (!current.meta.public) {
    void router.push({ name: 'login', query: { redirect: current.fullPath } });
  }
});

// Cloud (ADR-175): a request refused until the account sets up 2FA or verifies its email
// sends the user to the page that lifts that gate.
setRestrictedHandler(async () => {
  if (!auth().user) return;
  await auth().loadAccount();
  const gate = auth().restriction;
  if (gate && router.currentRoute.value.name !== GATE_ROUTE[gate]) {
    void router.replace(gateFor(gate, router.currentRoute.value.fullPath));
  }
});

const i18n = createAppI18n();
// The read-only demo refused a change (ADR-122): say so wherever it happened.
setReadOnlyHandler(() => useToastStore(pinia).show(i18n.global.t('demo.readOnly'), 'warning'));

createApp(App).use(pinia).use(router).use(i18n).mount('#app');
