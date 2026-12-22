<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { ServerWorkloadDetail } from '@watchlog/api-types';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { api } from '@/api/client';
import { Check, Copy, Route, ScrollText } from '@lucide/vue';
import CauseChain from '@/components/causes/CauseChain.vue';
import { CHECK_STATUS } from '@/components/causes/causeIcons';
import TonePill from '@/components/kube/TonePill.vue';
import LogsPanel from '@/components/logs/LogsPanel.vue';
import SourceChip from '@/components/servers/SourceChip.vue';
import WorkloadCharts from '@/components/servers/WorkloadCharts.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import LoadingIndicator from '@/components/ui/LoadingIndicator.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import { useLoader } from '@/composables/useLoader';
import { usePolling } from '@/composables/usePolling';
import { checksNode, type Chain, type ChainIcon } from '@/lib/cause-chain';
import { splitPhrase } from '@/lib/causes';
import { formatWhen } from '@/lib/format';
import { formatCores } from '@/lib/resources';
import { portsText, timelineBars, workloadLink } from '@/lib/servers';
import { formatBytes, formatValue } from '@/lib/units';
import { useFleetStore } from '@/stores/fleet';

// A service or process group on a server (ADR-207/208; the canvas "Workload"): resources
// against limits, the last hour of exits and restarts from the kernel with the releases
// marked, what it runs in or holds, and its connections. Aggregates only, never PIDs.
const REFRESH_MS = 30_000;
const { t, te } = useI18n();
const route = useRoute();
const server = computed(() => String(route.params.server));
const id = computed(() => String(route.params.workload));
const fleetStore = useFleetStore();

const page = useLoader(async () => {
  const f = fleetStore.fleet ?? (await fleetStore.load());
  if (!f) return undefined;
  return api<ServerWorkloadDetail>(
    `/clusters/${f.id}/servers/${encodeURIComponent(server.value)}/workloads/${encodeURIComponent(id.value)}`,
  );
});
const d = computed(() => page.data.value);
const w = computed(() => d.value?.workload);

const clock = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Stopped on purpose (ADR-321): a service that was stopped, a container a docker stop ended.
// A statement, not a problem: "stopped since <time>", never "failed" or "not found".
const stoppedLine = computed(() => {
  const x = w.value;
  if (!x?.stoppedAt || x.problem) return '';
  return t('causes.headline.stopped_at', {
    name: x.name,
    time: formatWhen(new Date(x.stoppedAt * 1000).toISOString()),
  });
});

const describe = computed(() => {
  const x = w.value;
  if (!x) return '';
  const where =
    x.source === 'service'
      ? t('servers.workload.service', { server: server.value })
      : x.unit
        ? t('servers.workload.processInUnit', { unit: x.unit, server: server.value })
        : t('servers.workload.processAlone', { server: server.value });
  const by =
    x.source === 'process' && x.note
      ? ` ${t('servers.workload.byRule', { rule: t(`servers.by.${x.note}`) })}`
      : '';
  return where + by;
});

// A service's throttled share and disk I/O now, from its charts' own queries.
const latest = ref<{ throttled: number | null; ioRead: number | null; ioWrite: number | null }>({
  throttled: null,
  ioRead: null,
  ioWrite: null,
});
const tiles = computed(() => {
  const x = w.value;
  const u = d.value?.usage;
  if (!x || !u) return [];
  const out: { label: string; value: string; sub?: string }[] = [
    {
      label: t('servers.workload.tiles.cpu'),
      value: x.cpuCores == null ? '–' : formatCores(x.cpuCores),
      sub: u.cpuLimitCores
        ? t('servers.workload.tiles.cpuLimit', { v: formatCores(u.cpuLimitCores) })
        : undefined,
    },
    {
      label: t('servers.workload.tiles.memory'),
      value: x.memoryBytes == null ? '–' : formatBytes(x.memoryBytes),
      sub: x.memoryLimitBytes
        ? t('servers.workload.tiles.limit', { v: formatBytes(x.memoryLimitBytes) })
        : t('servers.workload.tiles.noLimit'),
    },
  ];
  if (x.source === 'process') {
    out.push({ label: t('servers.workload.tiles.instances'), value: String(x.instances ?? '–') });
    if (u.threads != null)
      out.push({ label: t('servers.workload.tiles.threads'), value: String(u.threads) });
    if (u.openFiles != null)
      out.push({ label: t('servers.workload.tiles.openFiles'), value: String(u.openFiles) });
  } else {
    if (u.tasks != null)
      out.push({ label: t('servers.workload.tiles.tasks'), value: String(u.tasks) });
    const l = latest.value;
    if (l.throttled != null)
      out.push({
        label: t('servers.workload.tiles.throttled'),
        value: `${Math.round(l.throttled * 100)} %`,
        sub: t('servers.workload.tiles.throttledSub'),
      });
    if (l.ioRead != null || l.ioWrite != null)
      out.push({
        label: t('servers.workload.tiles.diskIo'),
        value: formatValue((l.ioRead ?? 0) + (l.ioWrite ?? 0), 'bytes_per_second'),
        sub: t('servers.workload.tiles.diskIoSub', {
          r: formatValue(l.ioRead ?? 0, 'bytes_per_second'),
          w: formatValue(l.ioWrite ?? 0, 'bytes_per_second'),
        }),
      });
  }
  out.push({
    label: t('servers.workload.tiles.restarts'),
    // A service's systemd restarts, a group's restarts from its starts and exits: 0 when none.
    value: String(Math.round(x.restarts24h ?? 0)),
  });
  if (x.lastExitCode != null)
    out.push({ label: t('servers.workload.tiles.lastExit'), value: String(x.lastExitCode) });
  if (u.startedAt)
    out.push({ label: t('servers.workload.tiles.started'), value: clock(u.startedAt) });
  return out;
});

// "14:05", or "Nov 17 14:05" before today.
const eventTime = (unix: number) => {
  const t = new Date(unix * 1000);
  const hm = t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return t.toDateString() === new Date().toDateString()
    ? hm
    : `${t.toLocaleDateString('en', { month: 'short', day: 'numeric' })} ${hm}`;
};
const bars = computed(() => (d.value ? timelineBars(d.value.timeline.points) : []));
const quiet = computed(() => bars.value.every((b) => b.crashes === 0 && b.restarts === 0));
const at = (unix: number) => {
  const tl = d.value?.timeline;
  if (!tl) return '0%';
  return `${((unix - tl.start) / (tl.end - tl.start)) * 100}%`;
};
const rate = (v: number) => (v >= 10 ? Math.round(v).toString() : v.toFixed(v >= 1 ? 1 : 2));
// The probable-cause card (ADR-213; the canvas): the cause's headline and what was checked.
const cause = computed(() => d.value?.cause);
const showCause = computed(() => !!w.value?.problem && !!cause.value);
const factVals = (f: Record<string, string | number | null>) => ({
  ...f,
  at: typeof f.releaseAt === 'number' ? clock(f.releaseAt) : '–',
  usage: typeof f.usage === 'number' ? formatBytes(f.usage) : '–',
  limit: typeof f.limit === 'number' ? formatBytes(f.limit) : '–',
  to: f.to ?? '–',
});
// The headline as a key and its values, so its cause's own words can be underlined (ADR-286):
// servers.cause.key.<code> is that phrase, in the same words as the sentence.
const causeSay = computed<{ key: string; values: Record<string, unknown> } | null>(() => {
  const c = cause.value;
  const x = w.value;
  if (!c || !x) return null;
  const code = typeof c.symptom.exitCode === 'number' ? c.symptom.exitCode : null;
  const base = { name: x.name, ...factVals(c.facts) };
  const pick = (key: string, values: Record<string, unknown> = base) => ({
    key: `servers.cause.headline.${key}`,
    values,
  });
  switch (c.code) {
    case 'release':
      return pick(code !== null ? 'release' : 'release_nocode', {
        ...base,
        code,
        minutes: c.facts.minutesAfter ?? 0,
      });
    case 'memory_limit':
      return Number(c.facts.oomKills ?? 0) > 0
        ? pick('memory_limit', { ...base, n: c.facts.oomKills })
        : pick('memory_near');
    case 'oom':
      return pick('oom');
    case 'dependency':
      return pick('dependency');
    case 'cpu_limit':
      return pick('cpu_limit');
    default:
      return pick('none');
  }
});
const causeHeadline = computed(() =>
  causeSay.value ? t(causeSay.value.key, causeSay.value.values) : '',
);
const causeParts = computed(() => {
  const s = causeSay.value;
  if (!s) return null;
  const key = s.key.replace('.headline.', '.key.');
  return te(key) ? splitPhrase(causeHeadline.value, t(key, s.values)) : null;
});
const causeChecks = computed(() =>
  (cause.value?.checks ?? []).map((c) => {
    let key = `servers.cause.check.${c.topic}_${c.result}`;
    if (c.topic === 'memory' && c.result === 'ok' && typeof c.facts.limit !== 'number')
      key = 'servers.cause.check.memory_ok_nolimit';
    return {
      key,
      result: c.result,
      ok: c.result === 'ok',
      explains: c.result === 'explains',
      possible: c.result === 'possible',
      vals: factVals(c.facts),
    };
  }),
);
// The card in the panel's language (1.12.0, ADR-278): the sentence, the symptom's circle
// joined to the cause's (or to its checks when nothing explains it), the checks as a strip.
const SYMPTOM_ICON: Record<string, ChainIcon> = {
  crash_looping: 'restart',
  restarting: 'restart',
  failed: 'restart',
  exited: 'restart',
  oom_killed: 'memory',
  unhealthy: 'workload',
};
const CAUSE_ICON: Record<string, ChainIcon> = {
  release: 'release',
  memory_limit: 'memory',
  oom: 'memory',
  dependency: 'connection',
  cpu_limit: 'cpu',
};
const causeChain = computed<Chain>(() => {
  const c = cause.value;
  const x = w.value;
  if (!c || !x?.problem) return { nodes: [], links: [] };
  const code = typeof c.symptom.exitCode === 'number' ? c.symptom.exitCode : null;
  const symptom = {
    icon: SYMPTOM_ICON[x.problem.kind] ?? 'workload',
    tone: 'symptom' as const,
    name: x.name,
    fact:
      code !== null
        ? { key: 'servers.cause.exits', values: { code } }
        : { key: `servers.cause.symptomLine.${x.problem.kind}`, values: {} },
  };
  const explains = causeChecks.value.find((k) => k.explains || k.possible);
  if (!c.code) {
    return {
      nodes: [symptom, checksNode(causeChecks.value.length)],
      links: [{ word: null, kind: 'neutral' }],
    };
  }
  const likely = c.state === 'likely';
  return {
    nodes: [
      symptom,
      {
        icon: CAUSE_ICON[c.code] ?? 'change',
        tone: likely ? 'root' : 'possible',
        name: { key: `servers.cause.what.${c.code}`, values: {} },
        nameSans: true,
        ...(explains ? { fact: { key: explains.key, values: explains.vals } } : {}),
        ...(likely ? { root: true } : {}),
      },
    ],
    links: [{ word: 'causes.connector.because', kind: likely ? 'toRoot' : 'possible' }],
  };
});
const copied = ref(false);
async function copyCause() {
  const lines = [causeHeadline.value, ...causeChecks.value.map((c) => `- ${t(c.key, c.vals)}`)];
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    copied.value = true;
    setTimeout(() => (copied.value = false), 2000);
  } catch {
    // The clipboard can be refused (an insecure origin): nothing to do.
  }
}

const rulesLink = computed(() =>
  fleetStore.fleet
    ? { name: 'cluster-settings', params: { id: fleetStore.fleet.id }, hash: '#process-rules' }
    : undefined,
);

const poll = usePolling(() => page.load(), REFRESH_MS);
onMounted(() => {
  void page.load();
  poll.start();
});
</script>

<template>
  <div class="flex flex-col gap-5">
    <nav
      class="flex flex-wrap items-center gap-1.5 text-13 text-text-muted"
      aria-label="breadcrumb"
    >
      <RouterLink
        :to="{ name: 'servers' }"
        class="inline-flex items-center hover:text-text max-lg:min-h-11"
        >{{ $t('nav.servers') }}</RouterLink
      >
      <span aria-hidden="true">/</span>
      <RouterLink
        :to="{ name: 'server', params: { server } }"
        class="inline-flex items-center hover:text-text max-lg:min-h-11"
        >{{ server }}</RouterLink
      >
      <template v-if="w?.unit">
        <span aria-hidden="true">/</span>
        <RouterLink
          :to="{ name: 'server-workload', params: { server, workload: `service:${w.unit}` } }"
          class="inline-flex items-center font-mono hover:text-text max-lg:min-h-11"
          >{{ w.unit }}</RouterLink
        >
      </template>
    </nav>
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :message="$t('servers.errors.workloadNotFound')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <SkeletonDetailHeader v-else-if="page.skeleton.value" :label="$t('common.loading')" />

    <header
      v-if="w"
      class="flex flex-wrap items-start justify-between gap-3"
      data-testid="workload-header"
    >
      <div class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="font-mono text-24 font-semibold text-text">{{ w.name }}</h2>
          <SourceChip :source="w.source" :label="$t(`servers.source.${w.source}`)" />
          <TonePill
            v-if="stoppedLine"
            tone="neutral"
            :label="$t('servers.workload.stopped')"
            data-testid="workload-stopped-pill"
          />
          <TonePill
            v-if="w.problem"
            :tone="w.problem.severity"
            :label="
              d?.crashLoopSince
                ? $t('servers.workload.crashSince', { t: clock(d.crashLoopSince) })
                : $t(`servers.problem.${w.problem.kind}`)
            "
          />
          <LoadingIndicator :active="page.refreshing.value" />
        </div>
        <p class="text-14 text-text-muted">{{ describe }}</p>
        <p v-if="w.ports.length" class="font-mono text-12 text-text-subtle">
          {{ $t('servers.workload.ports', { ports: portsText(w.ports) }) }}
        </p>
      </div>
      <div class="flex gap-2">
        <RouterLink
          :to="{ name: 'alerts', query: { tab: 'rules' } }"
          class="inline-flex min-h-9 items-center rounded-control border border-border px-3 text-13 text-text hover:bg-surface-2 max-lg:min-h-11"
          >{{ $t('servers.workload.alertRules') }}</RouterLink
        >
        <RouterLink
          v-if="w.source === 'process' && rulesLink"
          :to="rulesLink"
          class="inline-flex min-h-9 items-center rounded-control border border-border px-3 text-13 text-text hover:bg-surface-2 max-lg:min-h-11"
          >{{ $t('servers.workload.groupingRule') }}</RouterLink
        >
      </div>
    </header>

    <section
      v-if="stoppedLine"
      class="rounded-card border border-border bg-surface-1 px-8 py-6 max-md:px-4 max-md:py-4"
      data-testid="workload-stopped"
    >
      <p class="text-15 text-text">{{ stoppedLine }}</p>
    </section>

    <section
      v-if="showCause && w && cause"
      class="flex flex-col gap-6 rounded-card border border-border bg-surface-1 px-8 py-7 max-md:gap-5 max-md:px-4 max-md:py-4"
      data-testid="cause-card"
    >
      <header class="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <Route
          :class="[
            'size-4.5 shrink-0',
            !cause.code
              ? 'text-text-muted'
              : cause.state === 'likely'
                ? 'text-link'
                : 'text-warning-text',
          ]"
          aria-hidden="true"
          data-testid="cause-icon"
        />
        <h3 class="text-14 font-semibold text-text">
          {{
            $t('servers.cause.title', {
              name: w.name,
              symptom: $t(`servers.cause.symptom.${w.problem!.kind}`),
            })
          }}
        </h3>
        <span
          v-if="cause.code"
          :class="['text-12', cause.state === 'likely' ? 'text-text-muted' : 'text-warning-text']"
          data-testid="cause-state"
          >{{
            $t(`servers.cause.${cause.state === 'likely' ? 'likely' : 'possible'}`, {
              what: $t(`servers.cause.what.${cause.code}`),
            })
          }}</span
        >
        <span class="ml-auto flex flex-wrap gap-2 max-md:w-full">
          <a
            href="#logs"
            class="inline-flex h-8 items-center gap-1.5 rounded-control border border-border-strong bg-surface-2 px-2.5 text-12 font-medium text-text hover:bg-surface-3 max-lg:min-h-11"
            ><ScrollText class="size-3.5" aria-hidden="true" />{{ $t('servers.cause.seeLog') }}</a
          >
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-control border border-border-strong bg-surface-2 px-2.5 text-12 font-medium text-text hover:bg-surface-3 max-lg:min-h-11"
            @click="copyCause"
          >
            <Check v-if="copied" class="size-3.5 text-ok-text" aria-hidden="true" />
            <Copy v-else class="size-3.5" aria-hidden="true" />
            {{ copied ? $t('servers.cause.copied') : $t('servers.cause.copy') }}
          </button>
        </span>
      </header>
      <p
        class="max-w-[55rem] text-24 leading-[1.18] font-bold tracking-tight text-pretty text-text md:text-32"
        data-testid="cause-headline"
      >
        <template v-if="causeParts"
          >{{ causeParts[0]
          }}<span
            class="underline decoration-primary decoration-[3px] underline-offset-[7px]"
            data-testid="cause-key"
            >{{ causeParts[1] }}</span
          >{{ causeParts[2] }}</template
        >
        <template v-else>{{ causeHeadline }}</template>
      </p>
      <CauseChain
        :chain="causeChain"
        :cluster-id="fleetStore.fleet?.id ?? ''"
        :severity="w.problem!.kind === 'unhealthy' ? 'warning' : 'critical'"
      />
      <!-- One row, as the panel's (ADR-286): the title, then each check's round mark and line. -->
      <section
        class="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-border pt-5"
        data-testid="cause-checks"
      >
        <h4 class="text-14 font-semibold text-text">{{ $t('causes.panel.checks') }}</h4>
        <ul class="flex flex-wrap items-center gap-x-5 gap-y-2.5" data-testid="cause-strip">
          <li
            v-for="c in causeChecks"
            :key="c.key"
            class="flex items-center gap-2.5 text-13 leading-tight"
            :class="c.explains ? 'text-text' : 'text-text-muted'"
            :data-result="c.result"
            data-testid="cause-strip-item"
          >
            <span
              :class="[
                'flex size-7.5 shrink-0 items-center justify-center rounded-full',
                CHECK_STATUS[c.result].circle,
              ]"
              aria-hidden="true"
            >
              <component
                :is="CHECK_STATUS[c.result].icon"
                :class="['size-3.5', CHECK_STATUS[c.result].icon_]"
                :stroke-width="1.8"
              />
            </span>
            <span class="break-words"
              ><span class="sr-only">{{ $t(`causes.panel.checkResult.${c.result}`) }}: </span
              >{{ $t(c.key, c.vals) }}</span
            >
          </li>
        </ul>
      </section>
    </section>

    <dl v-if="tiles.length" class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <div
        v-for="x in tiles"
        :key="x.label"
        class="rounded-card border border-border bg-surface-1 px-4 py-3"
      >
        <dt class="text-11 tracking-[0.08em] text-text-muted uppercase">{{ x.label }}</dt>
        <dd class="mt-1 text-16 font-semibold text-text tabular">{{ x.value }}</dd>
        <dd v-if="x.sub" class="text-12 text-text-subtle">{{ x.sub }}</dd>
      </div>
    </dl>

    <!-- Over the top bar's time range, as on the pod and container pages. -->
    <WorkloadCharts
      v-if="w && d && fleetStore.fleet && w.source !== 'container'"
      :key="`charts-${server}/${id}`"
      :cluster-id="fleetStore.fleet.id"
      :host="server"
      :source="w.source"
      :name="w.name"
      :unit="w.source === 'process' ? w.unit : null"
      :releases="d.timeline.releases"
      @latest="(v) => (latest = v)"
    />
    <RouterLink
      v-else-if="w?.source === 'container'"
      :to="{ name: 'docker-container', params: { host: server, name: w.name } }"
      class="self-start text-13 text-link hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
      data-testid="container-page-link"
      >{{ $t('servers.workload.charts.containerPage') }}</RouterLink
    >

    <section
      v-if="d"
      class="flex flex-col gap-5 rounded-card border border-border bg-surface-1 px-5 py-4"
    >
      <div data-testid="exit-timeline">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="text-14 font-semibold text-text">
            {{ $t('servers.workload.timeline.title') }}
          </h3>
          <span class="text-12 text-text-muted">{{ $t('servers.workload.timeline.hint') }}</span>
        </div>
        <div class="relative mt-3 h-24 border-b border-border">
          <div class="absolute inset-0 flex items-end gap-px">
            <div
              v-for="b in bars"
              :key="b.t"
              class="flex-1 rounded-t-sm"
              :class="b.crashes > 0 ? 'bg-critical' : b.restarts > 0 ? 'bg-warning' : ''"
              :style="{ height: `${Math.max(b.h * 100, b.crashes || b.restarts ? 6 : 0)}%` }"
              :title="
                $t('servers.workload.timeline.bar', {
                  t: clock(b.t),
                  crashes: b.crashes,
                  restarts: b.restarts,
                })
              "
            />
          </div>
          <div
            v-for="r in d.timeline.releases"
            :key="r"
            class="absolute inset-y-0 border-l border-dashed border-text-muted"
            :style="{ left: at(r) }"
            data-testid="release-marker"
          />
        </div>
        <div
          class="mt-1.5 flex flex-wrap justify-between gap-x-3 font-mono text-12 text-text-subtle"
        >
          <span>{{ clock(d.timeline.start) }}</span>
          <span
            v-for="r in d.timeline.releases.slice(-1)"
            :key="r"
            class="text-text max-md:order-last max-md:w-full"
          >
            {{ clock(r) }} {{ $t('servers.workload.timeline.release') }}
          </span>
          <span>{{ clock(d.timeline.end) }}</span>
        </div>
        <p v-if="quiet" class="mt-2 text-13 text-text-muted">
          {{ $t('servers.workload.timeline.empty') }}
        </p>
      </div>

      <div data-testid="workload-events">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="text-14 font-semibold text-text">
            {{ $t('servers.workload.events.title') }}
          </h3>
          <RouterLink
            :to="{ name: 'events', query: { host: server, workload: id, type: 'all' } }"
            class="text-12 text-link hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
            data-testid="workload-events-link"
            >{{ $t('servers.workload.events.all') }}</RouterLink
          >
        </div>
        <ul v-if="d.events.length" class="mt-2 flex flex-col gap-1.5 text-13">
          <li
            v-for="e in d.events"
            :key="`${e.reason}/${e.lastSeen}`"
            class="flex flex-wrap items-baseline gap-x-2"
            data-testid="workload-event"
          >
            <span class="font-mono text-12 text-text-subtle">{{ eventTime(e.lastSeen) }}</span>
            <span
              class="font-medium"
              :class="e.type === 'Warning' ? 'text-warning-text' : 'text-text'"
              >{{ e.reason }}</span
            >
            <span class="min-w-0 text-text-muted">{{ e.message }}</span>
            <span v-if="e.count > 1" class="font-mono text-12 text-text-subtle"
              >×{{ e.count }}</span
            >
          </li>
        </ul>
        <p v-else class="mt-2 text-13 text-text-muted">{{ $t('servers.workload.events.empty') }}</p>
      </div>

      <div v-if="d.related.length">
        <h3 class="mb-2 text-14 font-semibold text-text">
          {{
            w?.source === 'service'
              ? $t('servers.workload.related.children')
              : $t('servers.workload.related.parent')
          }}
        </h3>
        <ul class="flex flex-col gap-1.5">
          <li
            v-for="r in d.related"
            :key="r.id"
            class="flex items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2 text-13"
          >
            <RouterLink :to="workloadLink(server, r)" class="font-mono text-text hover:underline">{{
              r.name
            }}</RouterLink>
            <span class="flex items-center gap-3 font-mono text-12 text-text-muted tabular">
              <span>{{ r.cpuCores == null ? '–' : formatCores(r.cpuCores) }}</span>
              <span>{{ r.memoryBytes == null ? '–' : formatBytes(r.memoryBytes) }}</span>
              <TonePill
                v-if="r.problem"
                :tone="r.problem.severity"
                :label="$t(`servers.problem.${r.problem.kind}`)"
              />
            </span>
          </li>
        </ul>
        <p v-if="w?.source === 'process'" class="mt-2 text-12 text-text-subtle">
          {{ $t('servers.workload.privacy') }}
        </p>
      </div>
      <p v-else-if="w?.source === 'process'" class="text-12 text-text-subtle">
        {{ $t('servers.workload.privacy') }}
      </p>

      <div>
        <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="text-14 font-semibold text-text">
            {{ $t('servers.workload.connections.title') }}
          </h3>
          <span class="text-12 text-text-muted">{{ $t('servers.workload.connections.hint') }}</span>
        </div>
        <ul v-if="d.connections.length" class="flex flex-col gap-1.5">
          <li
            v-for="(e, i) in d.connections"
            :key="i"
            class="flex items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2 font-mono text-12"
          >
            <span class="truncate text-text">→ {{ e.to }}{{ e.port ? `:${e.port}` : '' }}</span>
            <span class="flex shrink-0 gap-2 tabular">
              <span class="text-text-muted">{{
                $t('servers.talksTo.rate', { v: rate(e.rate) })
              }}</span>
              <span :class="e.failed > 0 ? 'text-critical-text' : 'text-ok-text'">{{
                e.failed > 0
                  ? $t('servers.talksTo.failed', { v: rate(e.failed) })
                  : $t('servers.talksTo.ok')
              }}</span>
            </span>
          </li>
        </ul>
        <p v-else class="text-13 text-text-muted">{{ $t('servers.talksTo.empty') }}</p>
      </div>
    </section>
    <div v-if="w && fleetStore.fleet" id="logs">
      <LogsPanel
        :key="`${server}/${id}`"
        kind="workload"
        :cluster-id="fleetStore.fleet.id"
        :host="server"
        :workload="id"
      />
    </div>
  </div>
</template>
