<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { DemoScenarios } from '@watchlog/api-types';
import { AlignLeft, ArrowRight, Box, Database, Eye, Globe, Server } from '@lucide/vue';
import { computed, onMounted, ref, type Component } from 'vue';
import { useRoute } from 'vue-router';
import { agoShort } from '@/lib/format';
import DemoTopBar from './DemoTopBar.vue';
import { loadScenarios, setRun, useGuideWords } from './run';
import { SCENARIOS, type ScenarioIcon } from './scenarios';

// The demo's first page (ADR-314): what can be followed, each card with where it stands now.
// A scenario that hasn't happened in 7 days is not offered; six cards sit three across.
useGuideWords();
const route = useRoute();
const ICONS: Record<ScenarioIcon, Component> = {
  queue: AlignLeft,
  database: Database,
  box: Box,
  server: Server,
  globe: Globe,
};

const data = ref<DemoScenarios | null>(null);
const failed = ref(false);
onMounted(async () => {
  // Here, nothing is being followed: a later page shows no guide until a card is picked.
  setRun(null);
  try {
    data.value = await loadScenarios();
  } catch {
    failed.value = true;
  }
});

const cards = computed(() => {
  const found = new Map((data.value?.scenarios ?? []).map((s) => [s.id, s.occurrence]));
  return SCENARIOS.flatMap((def) => {
    const o = found.get(def.id);
    return o ? [{ def, o }] : [];
  });
});
/** Two by two for four (or two); three across for three, five and six. */
const grid = computed(() =>
  cards.value.length % 2 === 0 && cards.value.length <= 4
    ? 'md:grid-cols-2'
    : 'md:grid-cols-2 lg:grid-cols-3',
);
const gone = computed(() => typeof route.query.gone === 'string');
const ago = (iso: string) => agoShort(Math.floor(Date.parse(iso) / 1000));
</script>

<template>
  <div class="min-h-dvh overflow-y-auto bg-bg">
    <DemoTopBar />
    <main class="flex justify-center px-4 pt-8 pb-10 sm:px-6 sm:pt-10" data-testid="guide-picker">
      <div class="flex w-full max-w-[1080px] flex-col gap-6">
        <div class="flex flex-col items-center gap-2 text-center">
          <h1 class="text-24 font-bold tracking-tight text-text sm:text-32">
            {{ $t('guide.picker.title') }}
          </h1>
          <p class="max-w-[640px] text-14 text-text-muted sm:text-16">
            {{ $t('guide.picker.sub') }}
          </p>
        </div>

        <p
          v-if="gone"
          class="rounded-card border border-border bg-surface-1 px-4 py-3 text-center text-14 text-text-muted"
          role="status"
          data-testid="guide-gone"
        >
          {{ $t('guide.picker.gone') }}
        </p>

        <p
          v-if="failed"
          class="text-center text-14 text-critical-text"
          role="alert"
          data-testid="guide-error"
        >
          {{ $t('guide.picker.error') }}
        </p>
        <p v-else-if="!data" class="text-center text-14 text-text-muted" role="status">
          {{ $t('guide.picker.loading') }}
        </p>
        <p
          v-else-if="!cards.length"
          class="text-center text-14 text-text-muted"
          role="status"
          data-testid="guide-none"
        >
          {{ $t('guide.picker.none') }}
        </p>

        <ul v-if="cards.length" :class="['grid gap-4', grid]" data-testid="guide-cards">
          <li v-for="{ def, o } in cards" :key="def.id" class="flex">
            <RouterLink
              :to="{ name: 'scenario', params: { id: def.id } }"
              :class="[
                'flex w-full flex-col gap-3 rounded-card border bg-surface-1 p-5 text-text transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary',
                o.firing ? 'border-critical' : 'border-border',
              ]"
              :data-scenario="def.id"
              data-testid="guide-card"
            >
              <span class="flex items-center gap-2.5">
                <span
                  class="flex size-9 shrink-0 items-center justify-center rounded-control bg-surface-2"
                >
                  <component :is="ICONS[def.icon]" class="size-5" aria-hidden="true" />
                </span>
                <span
                  class="rounded-control bg-surface-2 px-2 py-0.5 font-mono text-12 whitespace-nowrap text-text-muted"
                  >{{ $t(`guide.tag.${def.tag}`) }}</span
                >
                <span class="ml-auto text-12" data-testid="guide-card-when">
                  <span v-if="o.firing" class="inline-flex items-center gap-1.5 text-critical-text">
                    <span
                      class="size-2 rounded-full bg-critical motion-safe:animate-pulse"
                      aria-hidden="true"
                    />{{ $t('guide.picker.now') }}
                  </span>
                  <span v-else class="text-text-muted">{{
                    $t('guide.picker.last', { ago: ago(o.resolvedAt ?? o.firedAt) })
                  }}</span>
                </span>
              </span>
              <span class="text-16 leading-snug font-bold tracking-tight">{{
                $t(`guide.s.${def.id}.title`)
              }}</span>
              <span class="text-14 text-text-muted">{{ $t(`guide.s.${def.id}.sub`) }}</span>
              <span class="mt-auto flex items-center gap-2.5 pt-1.5">
                <span class="text-12 text-text-subtle">{{ $t('guide.picker.steps') }}</span>
                <span
                  class="ml-auto inline-flex items-center gap-1.5 text-14 font-semibold text-primary"
                  >{{ $t('guide.picker.follow') }}<ArrowRight class="size-4" aria-hidden="true"
                /></span>
              </span>
            </RouterLink>
          </li>
        </ul>

        <div class="flex flex-wrap items-center justify-center gap-x-6 gap-y-2.5 text-center">
          <RouterLink
            :to="{ name: 'all-clusters' }"
            class="inline-flex min-h-11 items-center gap-2 text-14 font-semibold text-text hover:text-primary"
            data-testid="guide-look"
          >
            <Eye class="size-4" aria-hidden="true" />{{ $t('guide.picker.look')
            }}<ArrowRight class="size-4" aria-hidden="true" />
          </RouterLink>
          <span class="text-13 text-text-subtle">{{ $t('guide.picker.again') }}</span>
        </div>
      </div>
    </main>
  </div>
</template>
