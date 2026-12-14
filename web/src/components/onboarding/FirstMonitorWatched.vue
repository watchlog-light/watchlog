<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  Clock,
  LoaderCircle,
  Plus,
  Waypoints,
} from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import ErrorState from '@/components/ui/ErrorState.vue';
import UptimeBars from '@/components/uptime/UptimeBars.vue';
import { duration, hostOf, ms, type MonitorList } from '@/lib/uptime';
import { useUptimeStore } from '@/stores/uptime';

// The onboarding's last page for a website or API (ADR-290, design 9): the first monitor's row,
// then three next steps: the agent behind it ("Know why, not only when", leading into the
// install flow), more addresses, and where alerts go. Read every 5 s until its first check is
// in, then every 30 s.
const props = defineProps<{ monitorId: string }>();
const { t } = useI18n();
const uptime = useUptimeStore();

const list = ref<MonitorList | null>(null);
const failed = ref(false);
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
  const waiting = !monitor.value || monitor.value.state === 'waiting';
  timer = setTimeout(() => void read(), waiting ? 5_000 : 30_000);
}
onMounted(() => void read());
onBeforeUnmount(() => clearTimeout(timer));

const monitor = computed(() => list.value?.monitors.find((m) => m.id === props.monitorId) ?? null);
const host = computed(() =>
  monitor.value ? hostOf(monitor.value.kind, monitor.value.target) : '',
);
/** How many more the plan holds; null without a limit. */
const more = computed(() => {
  const max = list.value?.limits?.monitors;
  return max ? Math.max(0, max - (list.value?.monitors.length ?? 0)) : null;
});
// Links that look like BaseButton's primary and secondary buttons.
const BUTTON =
  'inline-flex h-9 items-center justify-center self-start rounded-control px-4 text-14 font-semibold whitespace-nowrap transition-colors max-lg:h-11 max-sm:self-stretch';
const PRIMARY = 'bg-primary text-on-primary hover:bg-primary-hover';
const SECONDARY = 'border border-border-strong text-text hover:bg-surface-2';
const emailOn = computed(() => (monitor.value?.channelIds.length ?? 0) > 0);
const stateWords = computed(() => {
  const m = monitor.value;
  if (!m) return '';
  if (m.state !== 'down') return t(`uptime.state.${m.state}`);
  const d = duration(Date.now() - m.stateSince);
  return t('uptime.state.down', { d: t(d.key, d.values ?? {}) });
});
</script>

<template>
  <main
    class="mx-auto flex w-full max-w-[1120px] flex-1 flex-col gap-6 px-4 py-10 md:px-6 md:py-14"
    data-testid="wizard-watched"
  >
    <ErrorState v-if="failed" :message="$t('onboarding.watched.error')" @retry="read" />
    <div v-else-if="!monitor" class="flex items-center gap-2 text-14 text-text-muted">
      <LoaderCircle class="size-4 animate-spin" aria-hidden="true" />
      {{ $t('onboarding.watched.loading') }}
    </div>
    <template v-else>
      <div class="flex flex-col gap-2">
        <h1 class="text-24 font-semibold wrap-anywhere md:text-32" data-testid="watched-title">
          {{ $t('onboarding.watched.title', { host }) }}
        </h1>
        <p class="text-16 text-text-muted">
          {{ emailOn ? $t('onboarding.watched.introEmail') : $t('onboarding.watched.intro') }}
        </p>
      </div>

      <RouterLink
        :to="{ name: 'uptime-monitor', params: { id: monitor.id } }"
        class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-border bg-surface-1 px-5 py-4 transition-colors hover:bg-surface-2"
        data-testid="watched-row"
        :data-state="monitor.state"
      >
        <span
          :class="[
            'flex size-9 shrink-0 items-center justify-center rounded-full',
            monitor.state === 'down'
              ? 'bg-critical/15 text-critical-text'
              : monitor.state === 'up' || monitor.state === 'slow'
                ? 'bg-ok/15 text-ok-text'
                : 'bg-surface-3 text-text-muted',
          ]"
          aria-hidden="true"
        >
          <ArrowDown v-if="monitor.state === 'down'" class="size-4" />
          <ArrowUp v-else-if="monitor.state === 'up' || monitor.state === 'slow'" class="size-4" />
          <Clock v-else class="size-4" />
        </span>
        <span class="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
          <b class="truncate text-16 font-semibold text-text">{{ monitor.name }}</b>
          <span class="font-mono text-12 wrap-anywhere text-text-muted">
            {{ monitor.target }} ·
            {{ $t('uptime.every', { n: Math.round(monitor.intervalS / 60) }) }}
            ·
            {{
              monitor.checker.kind === 'cloud'
                ? $t('onboarding.watched.fromCloud')
                : $t('uptime.checker.onHost', { host: monitor.checker.host })
            }}
          </span>
        </span>
        <UptimeBars
          :bars="monitor.last24h"
          :label="$t('onboarding.watched.bars')"
          class="min-w-0 flex-[1_1_14rem]"
        />
        <span class="flex shrink-0 items-center gap-4">
          <span class="font-mono text-13 text-text-muted">{{ ms(monitor.lastCheck?.ms) }}</span>
          <span
            :class="[
              'text-14 font-medium',
              monitor.state === 'down' ? 'text-critical-text' : 'text-text',
            ]"
            data-testid="watched-state"
            >{{ stateWords }}</span
          >
        </span>
      </RouterLink>

      <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
        <section
          class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
          data-testid="watched-agent"
        >
          <h2 class="flex items-center gap-2 text-16 font-semibold">
            <Waypoints class="size-4.5 shrink-0 text-ok-text" aria-hidden="true" />
            {{ $t('onboarding.watched.agent.title') }}
          </h2>
          <p class="flex-1 text-14 leading-relaxed text-text-muted">
            {{ $t('onboarding.watched.agent.body') }}
          </p>
          <RouterLink
            :class="[BUTTON, PRIMARY]"
            :to="{ name: 'onboarding', query: { kind: 'kubernetes' } }"
            data-testid="watched-install"
          >
            {{ $t('onboarding.watched.agent.action') }}
          </RouterLink>
        </section>
        <section
          class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
          data-testid="watched-more"
        >
          <h2 class="flex items-center gap-2 text-16 font-semibold">
            <Plus class="size-4.5 shrink-0" aria-hidden="true" />
            {{ $t('onboarding.watched.more.title') }}
          </h2>
          <p class="flex-1 text-14 leading-relaxed text-text-muted">
            {{ $t('onboarding.watched.more.body') }}
            <template v-if="more !== null">{{
              $t('onboarding.watched.more.left', { n: more }, more)
            }}</template>
          </p>
          <RouterLink
            :class="[BUTTON, SECONDARY]"
            :to="{ name: 'uptime-new', query: { scope: 'all' } }"
            data-testid="watched-add"
          >
            {{ $t('onboarding.watched.more.action') }}
          </RouterLink>
        </section>
        <section
          class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
          data-testid="watched-alerts"
        >
          <h2 class="flex items-center gap-2 text-16 font-semibold">
            <Bell class="size-4.5 shrink-0" aria-hidden="true" />
            {{ $t('onboarding.watched.alerts.title') }}
          </h2>
          <p class="flex-1 text-14 leading-relaxed text-text-muted">
            {{
              emailOn
                ? $t('onboarding.watched.alerts.emailOn')
                : $t('onboarding.watched.alerts.none')
            }}
          </p>
          <RouterLink
            :class="[BUTTON, SECONDARY]"
            :to="{ name: 'settings', query: { tab: 'channels' } }"
            data-testid="watched-channels"
          >
            {{ $t('onboarding.watched.alerts.action') }}
          </RouterLink>
        </section>
      </div>

      <div class="flex justify-end border-t border-border pt-5">
        <RouterLink
          :to="{ name: 'uptime', query: { scope: 'all' } }"
          class="inline-flex min-h-11 items-center gap-1.5 text-14 text-text-muted hover:text-text"
          data-testid="watched-dashboard"
        >
          {{ $t('onboarding.watched.dashboard') }}
          <ArrowRight class="size-4" aria-hidden="true" />
        </RouterLink>
      </div>
    </template>
  </main>
</template>
