<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { DemoScenarioOccurrence, DemoScenarios } from '@watchlog/api-types';
import { AlignLeft, ArrowRight, Box, Database, Globe, Server } from '@lucide/vue';
import { computed, onMounted, ref, type Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { formatWhen } from '@/lib/format';
import { LINKS } from '@/lib/links';
import DemoTopBar from './DemoTopBar.vue';
import { loadCause, loadScenarios, run, setRun, useGuideWords } from './run';
import { SCENARIOS, scenarioOf, signupHref, type ScenarioIcon } from './scenarios';

// The last step (ADR-314): the path just followed, the way to the same on one's own cluster or
// servers (a Cloud sign-up that records the scenario, ADR-311), and the other scenarios.
useGuideWords();
const route = useRoute();
const router = useRouter();
const ICONS: Record<ScenarioIcon, Component> = {
  queue: AlignLeft,
  database: Database,
  box: Box,
  server: Server,
  globe: Globe,
};

const id = computed(() => String(route.params.id ?? ''));
const def = computed(() => scenarioOf(id.value));
const data = ref<DemoScenarios | null>(null);
const occurrence = computed<DemoScenarioOccurrence | null>(() => {
  if (run.value?.id === id.value) return run.value.o;
  return data.value?.scenarios.find((s) => s.id === id.value)?.occurrence ?? null;
});
/** Whether WatchLog named a cause for it: a recorded "none" gets no "Cause named". */
const named = ref(true);
onMounted(async () => {
  if (!def.value) {
    await router.replace({ name: 'scenarios' });
    return;
  }
  if (run.value?.id === id.value) setRun({ ...run.value, step: 4 });
  data.value = await loadScenarios().catch(() => null);
  const o = occurrence.value;
  const a = o ? await loadCause(o) : null;
  named.value = !a || a.state !== 'none';
});

const others = computed(() => {
  const found = new Set((data.value?.scenarios ?? []).filter((s) => s.occurrence).map((s) => s.id));
  return SCENARIOS.filter((s) => s.id !== id.value && found.has(s.id)).slice(0, 3);
});
const signup = computed(() => signupHref(LINKS.cloudSignup, window.location.origin, id.value));

function follow(next: string) {
  setRun(null);
  void router.push({ name: 'scenario', params: { id: next } });
}
function lookAround() {
  setRun(null);
  void router.push({ name: 'all-clusters' });
}
</script>

<template>
  <div class="min-h-dvh overflow-y-auto bg-bg">
    <DemoTopBar :scenario="id" />
    <main v-if="def" class="flex justify-center px-4 py-10 sm:px-6" data-testid="guide-done">
      <div class="flex w-full max-w-[780px] flex-col items-center gap-6 text-center">
        <p class="font-mono text-11 tracking-widest text-primary uppercase">
          {{ $t('guide.panel.stepOf', { n: 4 }) }}
        </p>
        <h1 class="text-24 font-bold tracking-tight text-text sm:text-32">
          {{ $t('guide.done.title') }}
        </h1>
        <p
          class="flex flex-wrap items-center justify-center gap-2.5 font-mono text-12"
          data-testid="guide-done-path"
        >
          <span
            v-if="occurrence"
            class="rounded-control bg-surface-2 px-2 py-0.5 whitespace-nowrap text-text-muted"
            >{{ $t('guide.done.alertAt', { time: formatWhen(occurrence.firedAt) }) }}</span
          >
          <span v-if="occurrence" class="text-text-subtle" aria-hidden="true">→</span>
          <template v-if="named">
            <span
              class="rounded-control bg-surface-2 px-2 py-0.5 whitespace-nowrap text-text-muted"
              data-testid="guide-done-cause"
              >{{ $t('guide.done.cause') }}</span
            >
            <span class="text-text-subtle" aria-hidden="true">→</span>
          </template>
          <span class="rounded-control bg-primary-soft px-2 py-0.5 text-primary">{{
            $t(`guide.s.${def.id}.evidence`)
          }}</span>
        </p>
        <p class="max-w-[580px] text-14 text-text-muted sm:text-16">
          {{ $t(def.server ? 'guide.done.bodyServer' : 'guide.done.body') }}
        </p>
        <div class="flex flex-col items-center gap-2.5">
          <a
            :href="signup"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-14 items-center justify-center gap-2 rounded-card bg-primary px-8 text-16 font-semibold text-on-primary shadow-menu hover:bg-primary-hover"
            data-testid="guide-signup"
          >
            {{ $t(def.server ? 'guide.done.ctaServer' : 'guide.done.cta')
            }}<ArrowRight class="size-5" aria-hidden="true" />
          </a>
          <i18n-t keypath="guide.done.free" tag="span" class="text-13 text-text-muted">
            <template #link>
              <a
                :href="LINKS.install"
                target="_blank"
                rel="noopener noreferrer"
                class="text-text underline"
                data-testid="guide-self-host"
                >{{ $t('guide.done.selfHost') }}</a
              >
            </template>
          </i18n-t>
        </div>
        <div class="flex w-full flex-col items-center gap-3 border-t border-border pt-6">
          <template v-if="others.length">
            <p class="text-14 text-text-muted">{{ $t('guide.done.other') }}</p>
            <div class="grid w-full gap-3 sm:grid-cols-3" data-testid="guide-others">
              <button
                v-for="o in others"
                :key="o.id"
                type="button"
                class="flex min-h-14 items-center gap-2.5 rounded-card border border-border bg-surface-1 px-4 py-3 text-left text-14 font-semibold text-text hover:bg-surface-2"
                :data-scenario="o.id"
                data-testid="guide-other"
                @click="follow(o.id)"
              >
                <component :is="ICONS[o.icon]" class="size-4 shrink-0" aria-hidden="true" />
                <span class="flex-1">{{ $t(`guide.s.${o.id}.short`) }}</span>
                <ArrowRight class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
              </button>
            </div>
          </template>
          <button
            type="button"
            class="min-h-11 text-14 text-text-muted underline hover:text-text"
            data-testid="guide-keep"
            @click="lookAround"
          >
            {{ $t('guide.done.keep') }}
          </button>
        </div>
      </div>
    </main>
  </div>
</template>
