<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, Box, Check, LoaderCircle, Server, X } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/client';
import ActivationHeader from '@/components/activation/ActivationHeader.vue';
import EmailSteps from '@/components/activation/EmailSteps.vue';
import StartArt from '@/components/activation/StartArt.vue';
import WebsiteCheck from '@/components/activation/WebsiteCheck.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import { useOnboardingStatus } from '@/composables/useOnboardingStatus';
import { mmss, recordEmailLink } from '@/lib/activation';
import { hostOf, ms, type MonitorList } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { usePlanStore } from '@/stores/plan';
import { useStartStore } from '@/stores/start';
import { useUptimeStore } from '@/stores/uptime';

// The first result (ADR-311, design 2). `?monitor=`: the first monitor's first check, up (a
// green tick, how fast it answered, how often it is checked, from the plan) or not answering
// (a red cross, "Check the address" first); then "Later, when you have two minutes": the agent
// where it runs. `?id=`: a cluster or fleet's first report ("<name> is connected." and what we
// see so far); where Uptime runs and nothing is checked yet, "Also check it from outside".
const SLOTS = 12;
const { t } = useI18n();
const auth = useAuthStore();
const clusters = useClustersStore();
const plan = usePlanStore();
const start = useStartStore();
const uptime = useUptimeStore();
const route = useRoute();
const router = useRouter();

const monitorId = computed(() =>
  typeof route.query.monitor === 'string' ? route.query.monitor : null,
);
const clusterId = computed(() =>
  !monitorId.value && typeof route.query.id === 'string' ? route.query.id : null,
);

// ------------------------------------------------------------------ a monitor's first check
const list = ref<MonitorList | null>(null);
const failed = ref(false);
/** The checks seen on this page, oldest first: the row of twelve. */
const seen = ref<{ at: number; ok: boolean }[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;
async function read() {
  clearTimeout(timer);
  try {
    list.value = await api<MonitorList>('/uptime/monitors');
    uptime.set(list.value);
    failed.value = false;
  } catch {
    failed.value = !list.value;
  }
  const c = monitor.value?.lastCheck;
  if (c && !seen.value.some((s) => s.at === c.at)) seen.value = [...seen.value, c].slice(-SLOTS);
  const waiting = !monitor.value || monitor.value.state === 'waiting';
  timer = setTimeout(() => void read(), waiting ? 3_000 : 15_000);
}
const monitor = computed(() => list.value?.monitors.find((m) => m.id === monitorId.value) ?? null);
const host = computed(() =>
  monitor.value ? hostOf(monitor.value.kind, monitor.value.target) : '',
);
const checked = computed(() => !!monitor.value && monitor.value.state !== 'waiting');
const down = computed(() => monitor.value?.state === 'down');
const emailOn = computed(() => (monitor.value?.channelIds.length ?? 0) > 0);
/** "every 5 minutes", from the monitor (the plan's shortest interval when it was made). */
const every = computed(() => {
  const s = monitor.value?.intervalS ?? 300;
  return s % 60 === 0
    ? t('activation.result.everyMin', { n: s / 60 }, s / 60)
    : t('activation.result.everyS', { n: s }, s);
});
const now = ref(Date.now());
const clock = setInterval(() => (now.value = Date.now()), 1000);
/** The first check usually answers in seconds; past 20 s, say it is on its way. */
const openedAt = Date.now();
const longWait = computed(() => !checked.value && now.value - openedAt > 20_000);
/** Waiting after a failed first check: it is checked once more before it reads as down. */
const recheck = computed(() => !checked.value && monitor.value?.lastCheck?.ok === false);
onBeforeUnmount(() => {
  clearInterval(clock);
  clearTimeout(timer);
});
const nextIn = computed(() => {
  const c = monitor.value?.lastCheck;
  if (!c || !monitor.value) return '';
  const left = c.at + monitor.value.intervalS * 1000 - now.value;
  return left > 0
    ? t('activation.result.nextIn', { t: mmss(left) })
    : t('activation.result.nextSoon');
});
const firstWhen = computed(() => {
  const at = seen.value[0]?.at ?? monitor.value?.lastCheck?.at;
  const ago = at ? now.value - at : 0;
  return ago < 60_000
    ? t('activation.result.firstNow')
    : t('activation.result.firstAgo', { n: Math.floor(ago / 60_000) }, Math.floor(ago / 60_000));
});
const errorText = computed(() => {
  const e = monitor.value?.error;
  return e?.text ?? e?.kind ?? '';
});

// ------------------------------------------------------------------ a cluster's first report
const { status } = useOnboardingStatus(clusterId);
const cluster = computed(() => clusters.list.find((c) => c.id === clusterId.value) ?? null);
const stepOf = (id: string) => status.value?.steps.find((s) => s.id === id);
const seeLine = computed(() => {
  const agent = stepOf('agent');
  const metrics = stepOf('metrics');
  const kind = cluster.value?.kind ?? 'kubernetes';
  if (!metrics || metrics.state !== 'done') return t('activation.result.connected.soon');
  const nodes = Math.max(agent?.nodes ?? 0, metrics.nodes ?? 0);
  const containers = metrics.containers ?? 0;
  if (kind === 'server') {
    const units = (metrics.units ?? 0) + (metrics.processGroups ?? 0);
    // A server without Docker: no "0 containers".
    return t(`activation.result.connected.${containers ? 'server' : 'serverOnly'}`, {
      servers: t('activation.count.servers', { n: nodes }, nodes),
      services: t('activation.count.services', { n: units }, units),
      containers: t('activation.count.containers', { n: containers }, containers),
    });
  }
  return t('activation.result.connected.kubernetes', {
    nodes: t('activation.count.nodes', { n: nodes }, nodes),
    containers: t('activation.count.containers', { n: containers }, containers),
  });
});
async function continueToApp() {
  if (cluster.value) clusters.select(cluster.value.id);
  if (!plan.loaded) await plan.load();
  // Free's Vitals is the example under an upgrade card: its own cluster's Overview instead.
  if (plan.info?.proFeatures) await router.push({ name: 'all-clusters' });
  else await router.push({ name: 'overview', query: { cluster: clusterId.value ?? undefined } });
}

onMounted(() => {
  recordEmailLink(route.query);
  start.stale();
  if (monitorId.value) void read();
  else if (clusterId.value) void clusters.load().catch(() => undefined);
  else void router.replace({ name: 'welcome' });
  if (auth.uptime && clusterId.value) void start.ensure();
});
watch(monitorId, (id) => {
  if (id) void read();
});

/** "Also check it from outside": Uptime runs here and nothing is checked yet. */
const alsoOutside = computed(
  () => !!clusterId.value && auth.uptime && start.state?.items.website?.done === false,
);
const teammate = ref(false);
const unsure = ref(false);
const PRIMARY =
  'inline-flex h-12 items-center justify-center gap-2 rounded-control bg-primary px-8 text-16 font-semibold text-on-primary shadow-[0_0_32px_-8px_var(--color-primary-glow)] transition-colors hover:bg-primary-hover max-sm:w-full';
</script>

<template>
  <div class="flex min-h-screen flex-col bg-bg text-text">
    <ActivationHeader />
    <main
      class="mx-auto flex w-full max-w-[880px] flex-1 flex-col items-center gap-6 px-4 pt-6 pb-12 text-center md:px-6 md:pt-10"
      data-testid="result"
    >
      <!-- A monitor -->
      <template v-if="monitorId">
        <ErrorState v-if="failed" :message="$t('onboarding.watched.error')" @retry="read" />
        <div
          v-else-if="!checked"
          class="flex flex-col items-center gap-3 py-16 text-text-muted"
          role="status"
          data-testid="result-waiting"
        >
          <span class="flex items-center gap-2 text-16">
            <LoaderCircle class="size-5 motion-safe:animate-spin" aria-hidden="true" />
            {{ $t('activation.result.checking', { host: host || '…' }) }}
          </span>
          <p v-if="recheck" class="max-w-[440px] text-14" data-testid="result-recheck">
            {{ $t('activation.result.recheck') }}
          </p>
          <p v-else-if="longWait" class="max-w-[440px] text-14" data-testid="result-long-wait">
            {{ $t('activation.result.longWait', { every }) }}
          </p>
        </div>
        <template v-else>
          <span
            :class="[
              'flex size-20 items-center justify-center rounded-full ring-8',
              down
                ? 'bg-critical text-on-critical ring-critical/20'
                : 'bg-primary text-on-primary ring-primary-soft',
            ]"
            aria-hidden="true"
          >
            <X v-if="down" class="size-9" />
            <Check v-else class="size-9" />
          </span>
          <h1
            class="text-26 leading-tight font-semibold tracking-tight wrap-anywhere md:text-32 lg:text-48"
            data-testid="result-title"
            :data-state="monitor?.state"
          >
            {{
              down
                ? $t('activation.result.downTitle', { host })
                : $t('activation.result.upTitle', { host })
            }}
          </h1>
          <p class="max-w-[46ch] text-16 text-text-muted">
            <template v-if="down">
              {{ errorText ? $t('activation.result.downWhy', { error: errorText }) : '' }}
              {{ $t('activation.result.downNext', { every }) }}
            </template>
            <template v-else>
              {{ $t('activation.result.upAnswered') }}
              <b class="text-text">{{ ms(monitor?.lastCheck?.ms) }}</b
              >.
              {{
                emailOn
                  ? $t('activation.result.upNextEmail', { every })
                  : $t('activation.result.upNext', { every })
              }}
            </template>
          </p>
          <div class="flex w-full max-w-[520px] flex-col gap-2" data-testid="result-slots">
            <ol class="grid grid-cols-12 gap-1.5" :aria-label="$t('activation.result.slots')">
              <li
                v-for="i in SLOTS"
                :key="i"
                :class="[
                  'h-6 rounded-[4px]',
                  seen[i - 1]
                    ? seen[i - 1]!.ok
                      ? 'bg-ok'
                      : 'bg-critical'
                    : 'border border-dashed border-border-strong',
                ]"
              />
            </ol>
            <div class="flex justify-between gap-4 text-12 text-text-muted">
              <span>{{ firstWhen }}</span>
              <span class="font-mono" data-testid="result-next">{{ nextIn }}</span>
            </div>
          </div>
          <div class="flex flex-col items-center gap-2 max-sm:w-full">
            <template v-if="down">
              <RouterLink
                :to="{ name: 'uptime-edit', params: { id: monitorId } }"
                :class="PRIMARY"
                data-testid="result-fix"
              >
                {{ $t('activation.result.fix') }}
              </RouterLink>
              <RouterLink
                :to="{ name: 'uptime-monitor', params: { id: monitorId } }"
                class="inline-flex min-h-11 items-center text-14 text-text-muted underline underline-offset-2 hover:text-text"
                data-testid="result-anyway"
              >
                {{ $t('activation.result.anyway') }}
              </RouterLink>
            </template>
            <template v-else>
              <RouterLink
                :to="{ name: 'uptime-monitor', params: { id: monitorId } }"
                :class="PRIMARY"
                data-testid="result-continue"
              >
                {{ $t('activation.result.continue') }}
                <ArrowRight class="size-4" aria-hidden="true" />
              </RouterLink>
              <RouterLink
                :to="{ name: 'uptime-new' }"
                class="inline-flex min-h-11 items-center text-14 text-text-muted underline underline-offset-2 hover:text-text"
                data-testid="result-another"
              >
                {{ $t('activation.result.another') }}
              </RouterLink>
            </template>
          </div>
        </template>
      </template>

      <!-- A cluster or fleet -->
      <template v-else-if="clusterId">
        <span
          class="flex size-20 items-center justify-center rounded-full bg-primary text-on-primary ring-8 ring-primary-soft"
          aria-hidden="true"
        >
          <Check class="size-9" />
        </span>
        <h1
          class="text-26 leading-tight font-semibold tracking-tight wrap-anywhere md:text-32 lg:text-48"
          data-testid="result-title"
          data-state="connected"
        >
          {{ $t('activation.result.connected.title', { name: cluster?.name ?? '' }) }}
        </h1>
        <p class="max-w-[46ch] text-16 text-text-muted" aria-live="polite" data-testid="result-see">
          {{ seeLine }}
        </p>
        <button type="button" :class="PRIMARY" data-testid="result-continue" @click="continueToApp">
          {{ $t('activation.result.continue') }}
          <ArrowRight class="size-4" aria-hidden="true" />
        </button>
      </template>

      <!-- Later, when you have two minutes -->
      <section
        v-if="(monitorId && checked) || alsoOutside"
        class="mt-6 flex w-full flex-col items-center gap-5 border-t border-border pt-10"
        data-testid="result-later"
      >
        <p class="font-mono text-11 tracking-widest text-text-muted uppercase">
          {{ $t('activation.result.later.kicker') }}
        </p>
        <template v-if="alsoOutside">
          <h2 class="text-20 font-semibold md:text-24">
            {{ $t('activation.result.outside.title') }}
          </h2>
          <p class="max-w-[52ch] text-14 text-text-muted md:text-16">
            {{ $t('activation.result.outside.body') }}
          </p>
          <WebsiteCheck inline class="w-full max-w-[560px] text-left" />
        </template>
        <template v-else>
          <h2 class="text-20 font-semibold md:text-24">
            {{ $t('activation.result.later.title') }}
          </h2>
          <p class="max-w-[60ch] text-14 text-text-muted md:text-16">
            {{ $t('activation.result.later.body', { host }) }}
            <span class="text-text">{{ $t('activation.result.later.example') }}</span>
            {{ $t('activation.result.later.where') }}
          </p>
          <div class="grid w-full gap-4 text-left md:grid-cols-2">
            <section
              v-for="k in ['kubernetes', 'server'] as const"
              :key="k"
              class="flex flex-col gap-4 rounded-card border border-border bg-surface-1 p-5"
              :data-testid="`result-${k}`"
            >
              <StartArt :kind="k" />
              <h3 class="flex items-center gap-2 text-16 font-semibold">
                <Box v-if="k === 'kubernetes'" class="size-5 text-text-muted" aria-hidden="true" />
                <Server v-else class="size-5 text-text-muted" aria-hidden="true" />
                {{ $t(`activation.result.later.${k}.title`) }}
              </h3>
              <p class="text-14 text-text-muted">{{ $t(`activation.result.later.${k}.body`) }}</p>
              <RouterLink
                :to="{ name: 'welcome-install', query: { kind: k } }"
                class="mt-auto inline-flex h-11 items-center justify-center gap-2 rounded-control border border-border-strong bg-bg text-14 font-semibold text-text transition-colors hover:bg-surface-2"
                :data-testid="`result-show-${k}`"
              >
                {{ $t('activation.showCommand') }}
                <ArrowRight class="size-4" aria-hidden="true" />
              </RouterLink>
            </section>
          </div>
          <div class="flex flex-wrap justify-center gap-x-6 gap-y-1">
            <button
              type="button"
              class="min-h-11 text-14 text-text-muted underline underline-offset-2 hover:text-text"
              :aria-expanded="teammate"
              data-testid="result-teammate"
              @click="teammate = !teammate"
            >
              {{ $t('activation.result.later.teammate') }}
            </button>
            <button
              type="button"
              class="min-h-11 text-14 text-text-muted underline underline-offset-2 hover:text-text"
              :aria-expanded="unsure"
              data-testid="result-unsure"
              @click="unsure = !unsure"
            >
              {{ $t('activation.result.later.unsure') }}
            </button>
          </div>
          <p
            v-if="unsure"
            class="max-w-[60ch] text-14 text-text-muted"
            data-testid="result-unsure-text"
          >
            {{ $t('activation.result.later.unsureText') }}
          </p>
          <div
            v-if="teammate"
            class="w-full max-w-[420px] rounded-card border border-border bg-surface-1 p-5 text-left"
          >
            <EmailSteps :cluster-id="null" to="" pick-kind focus />
          </div>
        </template>
      </section>
    </main>
  </div>
</template>
