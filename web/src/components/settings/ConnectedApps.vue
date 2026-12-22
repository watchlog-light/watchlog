<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { ConnectedApp, ConnectedAppList } from '@watchlog/api-types';
import { computed, onMounted, ref } from 'vue';
import { api, ApiError } from '@/api/client';
import AddByUrl from '@/components/settings/AddByUrl.vue';
import ConnectedAppDisconnect from '@/components/settings/ConnectedAppDisconnect.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import LoadingIndicator from '@/components/ui/LoadingIndicator.vue';
import { useLoader } from '@/composables/useLoader';
import { useNarrow } from '@/composables/useNarrow';
import { formatDay, lastPlace, lastUsedLabel } from '@/lib/api-tokens';
import { monogram } from '@/lib/connect';

// Settings → API tokens → Connected apps (ADR-274): the apps the user allowed through the MCP
// server's sign-in, each in one org, and how to connect Claude or ChatGPT by address. Absent
// where OAuth is off (the API answers 404): `available` tells the token list.
const props = defineProps<{ mcpUrl: string }>();
const emit = defineEmits<{ available: [boolean] }>();
const narrow = useNarrow();

/** null: OAuth is off here. */
const list = useLoader(async () => {
  try {
    return await api<ConnectedAppList>('/oauth/grants');
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
});
const apps = computed<ConnectedApp[]>(() => list.data.value?.apps ?? []);
const severalOrgs = computed(() => new Set(apps.value.map((a) => a.orgId)).size > 1);
const disconnecting = ref<ConnectedApp | null>(null);
const dialogOpen = computed({
  get: () => disconnecting.value !== null,
  set: (v) => {
    if (!v) disconnecting.value = null;
  },
});
const live = (a: ConnectedApp) => a.status === 'active';
const used = (a: ConnectedApp) => (a.lastUsedAt ? lastUsedLabel(a.lastUsedAt) : null);

onMounted(async () => {
  await list.load();
  if (list.loaded.value) emit('available', list.data.value !== null);
});
</script>

<template>
  <section
    v-if="!list.loaded.value || list.data.value !== null"
    class="flex flex-col gap-5"
    aria-labelledby="connected-apps-title"
    data-testid="connected-apps"
  >
    <header class="flex max-w-160 flex-col gap-2">
      <h2 id="connected-apps-title" class="flex items-center gap-2 text-20 font-semibold text-text">
        {{ $t('connectedApps.title') }}
        <LoadingIndicator :active="list.refreshing.value" />
      </h2>
      <p class="text-14 leading-relaxed text-text-muted">{{ $t('connectedApps.intro') }}</p>
    </header>
    <ErrorState
      v-if="list.error.value"
      :inline="list.loaded.value"
      :message="$t('connectedApps.loadFailed')"
      :retrying="list.loading.value"
      @retry="list.load"
    />
    <AddByUrl v-else-if="list.loaded.value && apps.length === 0" :url="props.mcpUrl" />
    <template v-else-if="apps.length > 0">
      <!-- Phones: one card per app. -->
      <ul v-if="narrow" class="flex flex-col gap-2.5" data-testid="connected-app-cards">
        <li
          v-for="a in apps"
          :key="a.id"
          class="flex flex-col gap-2 rounded-card border border-border bg-surface-1 p-3.5"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2.5">
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-control border border-border bg-surface-2 text-13 font-semibold text-text"
                aria-hidden="true"
                >{{ monogram(a.name) }}</span
              >
              <div class="min-w-0">
                <div
                  :class="[
                    'text-14 font-semibold wrap-anywhere',
                    live(a) ? 'text-text' : 'text-text-muted',
                  ]"
                >
                  {{ a.name }}
                </div>
                <div class="font-mono text-12 text-text-muted">
                  {{ a.redirectHost ?? $t('connectedApps.thisComputer') }}
                </div>
              </div>
            </div>
            <span
              :class="[
                'inline-flex h-[22px] items-center rounded-full px-2 text-12 font-medium whitespace-nowrap',
                live(a) ? 'bg-primary-soft text-ok-text' : 'bg-surface-3 text-text-muted',
              ]"
              >{{ $t(`connectedApps.status.${a.status}`) }}</span
            >
          </div>
          <span class="text-13 text-text-muted">
            {{ a.orgName }} ·
            {{ $t('connectedApps.card.connected', { date: formatDay(a.createdAt) }) }}
          </span>
          <span class="text-13 text-text-muted">
            {{ $t('connectedApps.card.lastUsed', { when: used(a) ?? $t('apiTokens.neverUsed') })
            }}<template v-if="lastPlace(a)"> · {{ lastPlace(a) }}</template> ·
            {{ $t('connectedApps.calls', { n: a.mcpCalls30d }, a.mcpCalls30d) }}
          </span>
          <button
            v-if="live(a)"
            type="button"
            class="mt-0.5 h-11 rounded-control border border-critical/40 text-14 font-medium text-critical-text"
            data-testid="connected-app-disconnect"
            @click="disconnecting = a"
          >
            {{ $t('connectedApps.disconnect.open') }}
          </button>
        </li>
      </ul>
      <div
        v-else
        class="overflow-x-auto rounded-card border border-border bg-surface-1"
        data-testid="connected-app-table"
      >
        <table class="w-full border-collapse text-13">
          <thead>
            <tr class="text-left text-11 tracking-wider text-text-muted uppercase">
              <th class="px-4.5 py-3 font-medium">{{ $t('connectedApps.columns.app') }}</th>
              <th v-if="severalOrgs" class="p-3 font-medium">
                {{ $t('connectedApps.columns.org') }}
              </th>
              <th class="p-3 font-medium">{{ $t('connectedApps.columns.connected') }}</th>
              <th class="p-3 font-medium">{{ $t('apiTokens.columns.lastUsed') }}</th>
              <th class="p-3 font-medium">{{ $t('apiTokens.columns.calls') }}</th>
              <th class="p-3 font-medium">{{ $t('apiTokens.columns.status') }}</th>
              <th class="px-4.5 py-3">
                <span class="sr-only">{{ $t('apiTokens.columns.actions') }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in apps" :key="a.id" class="border-t border-surface-3" :data-app="a.id">
              <td class="px-4.5 py-3">
                <div class="flex items-center gap-2.5">
                  <span
                    class="flex size-8 shrink-0 items-center justify-center rounded-control border border-border bg-surface-2 text-13 font-semibold text-text"
                    aria-hidden="true"
                    >{{ monogram(a.name) }}</span
                  >
                  <div class="min-w-0">
                    <div
                      :class="[
                        'text-14 font-medium wrap-anywhere',
                        live(a) ? 'text-text' : 'text-text-muted',
                      ]"
                    >
                      {{ a.name }}
                    </div>
                    <div class="font-mono text-12 text-text-muted">
                      {{ a.redirectHost ?? $t('connectedApps.thisComputer') }}
                    </div>
                  </div>
                </div>
              </td>
              <td v-if="severalOrgs" class="p-3 text-text">{{ a.orgName }}</td>
              <td class="p-3 whitespace-nowrap text-text">{{ formatDay(a.createdAt) }}</td>
              <td class="p-3 whitespace-nowrap">
                <span class="block text-text">{{ used(a) ?? $t('apiTokens.neverUsed') }}</span>
                <span v-if="lastPlace(a)" class="font-mono text-12 text-text-muted">{{
                  lastPlace(a)
                }}</span>
              </td>
              <td class="p-3 font-mono text-12 whitespace-nowrap text-text-muted">
                {{ $t('connectedApps.calls', { n: a.mcpCalls30d }, a.mcpCalls30d) }}
              </td>
              <td class="p-3">
                <span
                  :class="[
                    'inline-flex h-[22px] items-center rounded-full px-2 text-12 font-medium whitespace-nowrap',
                    live(a) ? 'bg-primary-soft text-ok-text' : 'bg-surface-3 text-text-muted',
                  ]"
                  :data-status="a.status"
                  >{{ $t(`connectedApps.status.${a.status}`) }}</span
                >
              </td>
              <td class="px-4.5 py-2.5 text-right whitespace-nowrap">
                <button
                  v-if="live(a)"
                  type="button"
                  class="h-9 rounded-control px-2.5 text-13 text-critical-text hover:bg-surface-2 max-lg:h-11"
                  data-testid="connected-app-disconnect"
                  @click="disconnecting = a"
                >
                  {{ $t('connectedApps.disconnect.open') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="text-12 leading-relaxed text-text-muted">
        {{ $t('connectedApps.footnote', { n: list.data.value?.limit ?? 20 }) }}
      </p>
      <AddByUrl :url="props.mcpUrl" compact />
    </template>
    <ConnectedAppDisconnect
      v-model:open="dialogOpen"
      :app="disconnecting"
      @disconnected="list.load"
    />
  </section>
</template>
