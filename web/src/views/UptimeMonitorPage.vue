<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowDown, ArrowLeft, ArrowUp, Globe, Minus, Pause, Pencil, Play } from '@lucide/vue';
import type { AlertChannelList } from '@watchlog/api-types';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { api, ApiError } from '@/api/client';
import CausePanel from '@/components/causes/CausePanel.vue';
import TimeSeriesChart from '@/components/charts/TimeSeriesChart.vue';
import UptimeBars from '@/components/uptime/UptimeBars.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import { useLoader } from '@/composables/useLoader';
import { usePolling } from '@/composables/usePolling';
import { formatWhen } from '@/lib/format';
import {
  chartOf,
  checkerWords,
  duration,
  every,
  kindWords,
  ms,
  percent,
  servedByLine,
  STATE_TONE,
  TONE_MARK,
  TONE_TEXT,
  whyLine,
  type Checks,
  type Incidents,
  type Monitor,
  type Words,
} from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useToastStore } from '@/stores/toast';

// One monitor (ADR-290): what it says now and, while it is down and linked to what serves it,
// why (Probable cause on that thing, live); its response time over the last hour against its
// usual range, its last 90 days, its incidents each with the Why it was found with, and the
// check itself. Refreshed every 30 s.
const { t, te } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const say = (w: Words) => t(w.key, w.values ?? {}, Number(w.values?.n ?? 1));
const route = useRoute();
const auth = useAuthStore();
const toast = useToastStore();
const id = computed(() => String(route.params.id));

const page = useLoader(async () => {
  try {
    const [m, incidents, checks] = await Promise.all([
      api<Monitor>(`/uptime/monitors/${id.value}`),
      api<Incidents>(`/uptime/monitors/${id.value}/incidents`),
      api<Checks>(`/uptime/monitors/${id.value}/checks?minutes=60`).catch(() => null),
    ]);
    return { m, incidents, checks };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
});
onMounted(() => void page.load());
watch(id, () => void page.load());
usePolling(() => page.load(), 30_000);

const channels = ref<AlertChannelList['channels']>([]);
onMounted(async () => {
  try {
    channels.value = (await api<AlertChannelList>('/alert-channels')).channels;
  } catch {
    // The check's card names the rules' channels instead.
  }
});

const m = computed(() => page.data.value?.m ?? null);
const tone = computed(() => (m.value ? STATE_TONE[m.value.state] : 'muted'));
const ICON = { ok: ArrowUp, warn: ArrowUp, crit: ArrowDown, muted: Minus } as const;
const mark = computed(() => (m.value?.state === 'paused' ? Pause : ICON[tone.value]));
const since = computed(() =>
  m.value && m.value.state !== 'up' ? say(duration(Date.now() - m.value.stateSince)) : null,
);

const chart = computed(() => {
  const c = page.data.value?.checks;
  if (!c) return null;
  const mon = m.value;
  const life = mon
    ? { createdAt: mon.createdAt, intervalS: mon.intervalS, pausedAt: mon.paused?.at ?? null }
    : undefined;
  const { points, gaps } = chartOf(c, life);
  // The DNS lookup on its own line (ADR-305): out of the response time, still worth seeing.
  const dns = c.dns?.length ? chartOf({ points: c.dns, stepS: c.stepS }, life).points : [];
  const u = m.value?.usual;
  return {
    series: [
      { name: t('uptime.columns.response'), points, colorToken: '--text' },
      ...(dns.some(([, v]) => v !== null)
        ? [{ name: t('uptime.detail.dnsLine'), points: dns }]
        : []),
    ],
    band: u
      ? {
          label: t('uptime.detail.usualBand'),
          low: points.map(([x]) => [x!, u.p25 / 1000]),
          high: points.map(([x]) => [x!, u.p75 / 1000]),
        }
      : undefined,
    areas: gaps.map((g) => ({
      ...g,
      label: t('uptime.detail.noAnswer'),
      colorToken: '--critical',
      opacity: 0.18,
    })),
    window: points.length
      ? ([points[0]![0]!, points[points.length - 1]![0]!] as [number, number])
      : undefined,
    empty: points.every(([, v]) => v === null),
  };
});

const incidents = computed(() => page.data.value?.incidents ?? null);
const incidentLength = (i: Incidents['incidents'][number]) =>
  say(duration((i.endedAt ?? Date.now()) - i.startedAt));
const incidentWhy = (i: Incidents['incidents'][number]) =>
  i.why
    ? whyLine(i.why, tr, (k) => te(k))
    : i.kind === 'slow'
      ? t('uptime.detail.slowIncident')
      : (i.error?.text ?? i.error?.kind ?? t('uptime.detail.noWhy'));

const alertsTo = computed(() => {
  const ids = m.value?.channelIds ?? [];
  const names = channels.value.filter((c) => ids.includes(c.id)).map((c) => c.name);
  return names.length ? names.join(', ') : t('uptime.detail.check.rulesOnly');
});
const expects = computed(() => {
  const x = m.value;
  if (!x) return '';
  if (x.kind === 'keyword') return t('uptime.detail.check.keyword', { keyword: x.keyword ?? '' });
  if (x.kind === 'http')
    return t('uptime.detail.check.status', { min: x.expectMin, max: x.expectMax });
  return t('uptime.detail.check.answers');
});

const acting = ref(false);
async function pauseOrResume() {
  if (!m.value) return;
  acting.value = true;
  try {
    await api(`/uptime/monitors/${m.value.id}/${m.value.paused ? 'resume' : 'pause'}`, {
      method: 'POST',
    });
    await page.load();
  } catch (err) {
    toast.show(
      err instanceof ApiError ? (err.problem?.detail ?? err.message) : String(err),
      'warning',
    );
  } finally {
    acting.value = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="uptime-monitor">
    <RouterLink
      :to="{ name: 'uptime' }"
      class="inline-flex min-h-11 w-fit items-center gap-1.5 text-14 text-text-muted hover:text-text"
    >
      <ArrowLeft class="size-4" aria-hidden="true" />{{ $t('uptime.detail.back') }}
    </RouterLink>

    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('uptime.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <SkeletonDetailHeader v-if="page.skeleton.value" :label="$t('common.loading')" />
    <EmptyState
      v-else-if="page.loaded.value && !m"
      :icon="Globe"
      :title="$t('uptime.detail.notFound')"
      description=""
    />

    <template v-else-if="m">
      <header class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex min-w-0 items-start gap-4">
          <span
            :class="[
              'flex size-11 shrink-0 items-center justify-center rounded-full',
              TONE_MARK[tone],
            ]"
            aria-hidden="true"
          >
            <component :is="mark" class="size-5" />
          </span>
          <div class="flex min-w-0 flex-col gap-1">
            <h1 class="text-24 font-semibold tracking-tight text-text" data-testid="uptime-title">
              {{ $t(`uptime.detail.title.${m.state}`, { name: m.name }) }}
              <span v-if="since" class="font-normal text-text-muted">{{
                $t('uptime.detail.for', { d: since })
              }}</span>
            </h1>
            <p class="font-mono text-13 break-words text-text-muted">
              {{ m.target }} · {{ say(kindWords(m)) }} {{ say(every(m.intervalS)) }} ·
              {{ $t('uptime.detail.from', { checker: say(checkerWords(m)) }) }}
            </p>
          </div>
        </div>
        <div v-if="auth.canManage" class="flex gap-2">
          <BaseButton
            variant="secondary"
            :loading="acting"
            data-testid="uptime-pause"
            :disabled="m.paused?.reason === 'blocked'"
            @click="pauseOrResume"
          >
            <component :is="m.paused ? Play : Pause" class="size-4" aria-hidden="true" />{{
              m.paused ? $t('uptime.detail.resume') : $t('uptime.detail.pause')
            }}
          </BaseButton>
          <BaseButton
            variant="secondary"
            data-testid="uptime-edit"
            @click="$router.push({ name: 'uptime-edit', params: { id: m.id } })"
          >
            <Pencil class="size-4" aria-hidden="true" />{{ $t('uptime.detail.edit') }}
          </BaseButton>
        </div>
      </header>

      <section
        v-if="m.state === 'down' && m.why"
        class="flex flex-col gap-2"
        data-testid="uptime-why-panel"
      >
        <p class="text-13 text-text-muted">
          <span class="font-semibold text-text">{{ $t('uptime.detail.whyTitle') }}</span>
          {{ $t('uptime.detail.whyFrom', { cluster: m.servedBy?.clusterName ?? '' }) }}
        </p>
        <CausePanel
          :cluster-id="m.why.clusterId"
          :subject="m.why.subject"
          :name="m.servedBy?.name"
        />
      </section>
      <p
        v-else-if="m.state === 'down' && m.error"
        class="rounded-card border border-critical/40 bg-critical/10 px-4 py-3 font-mono text-13 text-text"
        data-testid="uptime-error"
      >
        {{ m.error.kind }}<template v-if="m.error.text">: {{ m.error.text }}</template>
      </p>

      <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div class="flex min-w-0 flex-col gap-4">
          <TimeSeriesChart
            :title="$t('uptime.detail.response')"
            unit="seconds"
            :series="chart?.series ?? []"
            :band="chart?.band"
            :areas="chart?.areas"
            :window="chart?.window"
            :note="
              [
                m.usual
                  ? $t('uptime.detail.typical', { low: ms(m.usual.p25), high: ms(m.usual.p75) })
                  : '',
                $t('uptime.detail.withoutDns'),
              ]
                .filter(Boolean)
                .join(' · ')
            "
            :error="!chart"
            :empty-text="$t('uptime.detail.noChecks')"
            :error-text="$t('uptime.detail.chartError')"
            short
          />

          <section
            v-if="incidents"
            class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
            data-testid="uptime-90d"
          >
            <div class="flex items-baseline justify-between gap-3">
              <h2 class="text-16 font-semibold text-text">{{ $t('uptime.detail.days90') }}</h2>
              <span class="font-mono text-14 text-text">{{ percent(incidents.uptime90d) }}</span>
            </div>
            <UptimeBars :bars="incidents.last90d" :label="$t('uptime.detail.days90')" tall />
            <div class="flex justify-between font-mono text-12 text-text-subtle">
              <span>{{ $t('uptime.detail.daysAgo') }}</span
              ><span>{{ $t('uptime.detail.today') }}</span>
            </div>
          </section>

          <section
            v-if="incidents"
            class="flex flex-col rounded-card border border-border bg-surface-1 p-5"
            data-testid="uptime-incidents"
          >
            <h2 class="mb-2 text-16 font-semibold text-text">
              {{ $t('uptime.detail.incidents') }}
            </h2>
            <p v-if="!incidents.incidents.length" class="text-14 text-text-muted">
              {{ $t('uptime.detail.noIncidents') }}
            </p>
            <ul v-else>
              <li
                v-for="i in incidents.incidents"
                :key="i.id"
                class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 border-t border-border py-3 text-14 first:border-t-0 sm:grid-cols-[minmax(0,8rem)_5rem_minmax(0,1fr)]"
                data-testid="uptime-incident"
              >
                <span class="font-mono text-13 text-text-muted">{{
                  formatWhen(new Date(i.startedAt).toISOString())
                }}</span>
                <span
                  :class="[
                    'font-mono text-13',
                    i.endedAt ? 'text-text-muted' : 'text-critical-text',
                    i.kind === 'slow' ? 'text-warning-text' : '',
                  ]"
                  >{{ incidentLength(i) }}</span
                >
                <span class="col-span-2 text-text sm:col-span-1">{{ incidentWhy(i) }}</span>
              </li>
            </ul>
          </section>
        </div>

        <section
          class="h-fit rounded-card border border-border bg-surface-1 p-5"
          data-testid="uptime-check"
        >
          <h2 class="mb-3 text-16 font-semibold text-text">
            {{ $t('uptime.detail.check.title') }}
          </h2>
          <dl class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 text-14">
            <template
              v-for="row in [
                { k: 'type', v: say(kindWords(m)) },
                { k: 'every', v: say(every(m.intervalS)).replace(/^\S+\s/, '') },
                { k: 'from', v: say(checkerWords(m)) },
                { k: 'expects', v: expects },
                { k: 'downAfter', v: $t('uptime.detail.check.failed', { n: m.downAfter }) },
                { k: 'timeout', v: $t('uptime.detail.check.seconds', { n: m.timeoutS }) },
              ]"
              :key="row.k"
            >
              <dt class="border-t border-border py-2.5 text-text-muted">
                {{ $t(`uptime.detail.check.${row.k}`) }}
              </dt>
              <dd class="border-t border-border py-2.5 text-right font-mono text-13 text-text">
                {{ row.v }}
              </dd>
            </template>
            <template v-if="m.certificate">
              <dt class="border-t border-border py-2.5 text-text-muted">
                {{ $t('uptime.detail.check.certificate') }}
              </dt>
              <dd
                :class="[
                  'border-t border-border py-2.5 text-right font-mono text-13',
                  m.certificate.daysLeft < 14 ? 'text-warning-text' : 'text-text',
                ]"
              >
                {{
                  m.certificate.daysLeft < 0
                    ? $t('uptime.detail.check.expired')
                    : $t(
                        'uptime.detail.check.valid',
                        { n: m.certificate.daysLeft },
                        m.certificate.daysLeft,
                      )
                }}
              </dd>
            </template>
            <dt class="border-t border-border py-2.5 text-text-muted">
              {{ $t('uptime.detail.check.alertsTo') }}
            </dt>
            <dd class="border-t border-border py-2.5 text-right text-13 text-text">
              {{ alertsTo }}
            </dd>
            <dt class="border-t border-border py-2.5 text-text-muted">
              {{ $t('uptime.detail.check.servedBy') }}
            </dt>
            <dd
              class="border-t border-border py-2.5 text-right font-mono text-13 break-words text-text"
              data-testid="uptime-served-by"
            >
              <template v-if="m.servedBy">
                {{ servedByLine(m.servedBy) }}
                <span v-if="m.servedBy.gone" class="block font-sans text-warning-text">{{
                  $t('uptime.detail.check.gone')
                }}</span>
              </template>
              <template v-else>{{ $t('uptime.detail.check.none') }}</template>
            </dd>
          </dl>
          <p class="mt-3 text-12 text-text-muted">{{ $t('uptime.detail.check.note') }}</p>
        </section>
      </div>
      <p :class="['sr-only', TONE_TEXT[tone]]" aria-live="polite">
        {{ $t(`uptime.detail.title.${m.state}`, { name: m.name }) }}
      </p>
    </template>
  </div>
</template>
