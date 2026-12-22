<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Box, Search, X } from '@lucide/vue';
import { onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import { sameThing, servedByLine, type ServedBy } from '@/lib/uptime';

// "Served by" (ADR-290): the thing a monitor is linked to. What the agents already know serves
// the address's host is suggested (an Ingress's Service, the workload behind it) and, on a new
// monitor, picked until the person picks or removes one; any workload, Service, container, a
// server's service or process group, or application can be found by name.
const model = defineModel<ServedBy | null>({ required: true });
const props = defineProps<{ host: string; autoPick: boolean }>();
const { t } = useI18n();

const suggestions = ref<ServedBy[]>([]);
const things = ref<ServedBy[]>([]);
const query = ref('');
const searched = ref(false);
/** The person chose (or removed) one: suggestions no longer pick for them. */
const chosen = ref(!props.autoPick);

let hostTimer: ReturnType<typeof setTimeout> | undefined;
let queryTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  clearTimeout(hostTimer);
  clearTimeout(queryTimer);
});

async function ask(params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  return api<{ suggestions: ServedBy[]; things: ServedBy[] }>(`/uptime/served-by?${q}`);
}

watch(
  () => props.host,
  (host) => {
    clearTimeout(hostTimer);
    if (!host) {
      suggestions.value = [];
      return;
    }
    hostTimer = setTimeout(async () => {
      try {
        const answer = await ask({ host });
        if (props.host !== host) return;
        suggestions.value = answer.suggestions;
        if (!chosen.value) model.value = answer.suggestions[0] ?? null;
      } catch {
        suggestions.value = [];
      }
    }, 400);
  },
  { immediate: true },
);

watch(query, (q) => {
  clearTimeout(queryTimer);
  searched.value = false;
  if (q.trim().length < 2) {
    things.value = [];
    return;
  }
  queryTimer = setTimeout(async () => {
    try {
      const answer = await ask({ q: q.trim() });
      if (query.value !== q) return;
      things.value = answer.things;
      searched.value = true;
    } catch {
      things.value = [];
    }
  }, 300);
});

function pick(s: ServedBy | null) {
  chosen.value = true;
  model.value = s;
  query.value = '';
  things.value = [];
}

const kindLabel = (s: ServedBy) =>
  s.kind === 'workload' && s.workloadKind ? s.workloadKind : t(`uptime.thing.${s.kind}`);
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="served-by">
    <div
      v-if="model"
      class="flex min-h-11 items-center gap-2.5 rounded-control border border-border-strong bg-surface-2 px-3 py-2"
      data-testid="served-by-chosen"
    >
      <Box class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate font-mono text-13 text-text">{{
        servedByLine(model)
      }}</span>
      <span v-if="model.source" class="hidden shrink-0 text-12 text-link sm:inline">{{
        $t(`uptime.form.matched.${model.source}`)
      }}</span>
      <button
        type="button"
        class="flex size-8 shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-1 hover:text-text max-lg:size-11"
        :aria-label="$t('uptime.form.remove')"
        :title="$t('uptime.form.remove')"
        data-testid="served-by-remove"
        @click="pick(null)"
      >
        <X class="size-4" aria-hidden="true" />
      </button>
    </div>

    <template v-else>
      <div v-if="suggestions.length" class="flex flex-wrap items-center gap-2">
        <span class="text-12 text-text-muted">{{ $t('uptime.form.suggested') }}</span>
        <button
          v-for="s in suggestions"
          :key="servedByLine(s)"
          type="button"
          class="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-border px-2.5 font-mono text-12 text-text hover:bg-surface-2 max-lg:min-h-11"
          data-testid="served-by-suggestion"
          @click="pick(s)"
        >
          {{ servedByLine(s) }}
        </button>
      </div>
      <label class="relative block">
        <span class="sr-only">{{ $t('uptime.form.servedBy') }}</span>
        <Search
          class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-subtle"
          aria-hidden="true"
        />
        <input
          v-model="query"
          type="search"
          autocomplete="off"
          :placeholder="$t('uptime.form.search')"
          class="h-11 w-full rounded-control border border-border-strong bg-surface-1 pr-3 pl-9 text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none"
          data-testid="served-by-search"
        />
      </label>
      <ul
        v-if="things.length"
        class="max-h-72 overflow-y-auto rounded-control border border-border bg-surface-1"
        :aria-label="$t('uptime.form.found')"
      >
        <li v-for="s in things" :key="`${s.kind}:${s.clusterId}:${s.host ?? ''}:${s.name}`">
          <button
            type="button"
            :class="[
              'flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-2',
              sameThing(s, model) ? 'bg-surface-2' : '',
            ]"
            data-testid="served-by-thing"
            @click="pick(s)"
          >
            <span class="w-24 shrink-0 truncate text-12 text-text-muted">{{ kindLabel(s) }}</span>
            <span class="min-w-0 flex-1 truncate font-mono text-13 text-text">{{
              servedByLine(s)
            }}</span>
          </button>
        </li>
      </ul>
      <p v-else-if="searched" class="text-13 text-text-muted">
        {{ $t('uptime.form.nothingFound') }}
      </p>
    </template>
  </div>
</template>
