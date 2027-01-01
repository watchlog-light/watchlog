<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { EgressList, EgressListRow } from '@watchlog/api-types';
import { computed, onMounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { api } from '@/api/client';
import ComboBox from '@/components/ui/ComboBox.vue';
import type { CardSize } from '@/composables/useCardSize';
import { useListFilter } from '@/composables/useListFilter';
import { useLoader } from '@/composables/useLoader';
import { dayOf, imageShort, size as bytes, type Speaker } from '@/lib/egressMap';
import EgressMarks from './EgressMarks.vue';

// "Every address, one by one": the list under the Egress page's map (ADR-367). One row per address
// and port, private networks and local names too; the runs of one image are one row. Its search and
// filters stand in the page's address, so that an alert, a container or a workload can link here.
// Names come from DNS answers that anyone can register: text in their own cells, never links.
const props = defineProps<{
  clusterId: string;
  s: Speaker;
  /** How many rows there are, from the map's answer. */
  total: number;
  open: boolean;
  size: CardSize;
  /** The page's address, as the API's filters. */
  query: Record<string, string>;
  /** What a link or a seat of the map limited it to, in words. */
  only: string | null;
}>();
const emit = defineEmits<{
  'update:open': [open: boolean];
  set: [patch: Record<string, string | undefined>];
  clear: [];
  changed: [];
}>();
const { t } = useI18n();
const filter = useListFilter();

const path = computed(() => {
  const p = new URLSearchParams({ cluster: props.clusterId, ...props.query });
  if (props.s.range !== '24h') p.set('range', props.s.range);
  return `/egress/list?${p.toString()}`;
});
const list = useLoader(() => api<EgressList>(path.value));
const load = () => (props.open ? list.load() : undefined);
onMounted(load);
watch(() => [path.value, props.open], load);
defineExpose({ load });

const STATES = ['new', 'never', 'shut'] as const;
const state = computed(() => props.query.state);

// The same filters as ever: a cluster's namespaces and workloads, a fleet's servers, Compose
// projects and containers.
const ALL = '__all__';
const KEYS = {
  kubernetes: [
    ['namespace', 'namespaces', 'allNamespaces'],
    ['workload', 'workloads', 'allWorkloads'],
  ],
  servers: [
    ['host', 'hosts', 'allHosts'],
    ['project', 'projects', 'allProjects'],
    ['container', 'containers', 'allContainers'],
  ],
} as const;
const selects = computed(() =>
  KEYS[props.s.side]
    .map(([key, many, all]) => {
      const value = props.query[key];
      const names = new Set([...(list.data.value?.choices[many] ?? []), ...(value ? [value] : [])]);
      return {
        key,
        value: value ?? ALL,
        options: [
          { value: ALL, label: t(`egress.filter.${all}`) },
          ...[...names].sort().map((v) => ({ value: v, label: v })),
        ],
      };
    })
    .filter((x) => x.options.length > 2 || x.value !== ALL),
);
function pick(key: string, picked: string | string[] | null) {
  const v = typeof picked === 'string' && picked !== ALL ? picked : undefined;
  emit(
    'set',
    key === 'namespace'
      ? { namespace: v, workload: undefined, kind: undefined }
      : key === 'project'
        ? { project: v, service: undefined }
        : { [key]: v },
  );
}

const SHOWN = computed(() => list.data.value?.rows ?? []);
const whoOf = (r: EgressListRow) => {
  const oneOff = r.oneOff
    ? r.oneOff.image
      ? t('egress.map.list.runs', { n: r.oneOff.runs, image: imageShort(r.oneOff.image) })
      : t(`egress.map.app.oneOff.${props.s.side}`)
    : null;
  const more = r.whoCount - r.who.length;
  return (
    oneOff ?? [...r.who, ...(more > 0 ? [t('egress.map.andMore', { n: more })] : [])].join(', ')
  );
};
const sinceOf = (r: EgressListRow) =>
  r.before
    ? t('egress.map.list.before', { day: dayOf(r.since, props.s) })
    : dayOf(r.since, props.s);
const clearAll = () => {
  filter.clearText();
  emit('clear');
};
</script>

<template>
  <details
    class="list"
    :open="open"
    :data-size="size"
    data-testid="egress-list"
    @toggle="emit('update:open', ($event.target as HTMLDetailsElement).open)"
  >
    <summary data-testid="egress-list-head">
      {{ $t('egress.map.list.title') }}<span class="n">{{ total.toLocaleString('en') }}</span>
      <svg class="caret" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </summary>
    <div v-if="open" class="inside">
      <div class="tools" data-testid="egress-filters">
        <label class="search">
          <span class="sr-only">{{ $t('egress.map.list.search') }}</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17">
            <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4" />
          </svg>
          <input
            v-model="filter.input.value"
            type="search"
            autocomplete="off"
            spellcheck="false"
            :placeholder="
              $t(
                s.side === 'servers'
                  ? 'egress.map.list.placeholder'
                  : 'egress.map.list.placeholderKubernetes',
              )
            "
            data-testid="egress-search"
            @keydown.esc.prevent="filter.clearText"
          />
        </label>
        <ComboBox
          v-for="x in selects"
          :key="x.key"
          class="pick w-44"
          variant="page"
          :model-value="x.value"
          :options="x.options"
          :label="$t(`egress.filter.${x.key}`)"
          :testid="`filter-${x.key}`"
          @update:model-value="(v) => pick(x.key, v)"
        />
        <div class="seg" role="group" :aria-label="$t('egress.map.list.state.label')">
          <button
            type="button"
            :aria-pressed="!state"
            data-testid="state-all"
            @click="emit('set', { state: undefined })"
          >
            {{ $t('egress.map.list.state.all') }}
          </button>
          <button
            v-for="x in STATES"
            :key="x"
            type="button"
            :aria-pressed="state === x"
            :data-testid="`state-${x}`"
            @click="emit('set', { state: x })"
          >
            {{ $t(`egress.map.list.state.${x}`) }}
          </button>
        </div>
        <button
          v-if="only"
          type="button"
          class="only"
          :aria-label="$t('egress.map.list.remove', { name: only })"
          data-testid="egress-only"
          @click="clearAll"
        >
          <span>{{ $t('egress.map.list.only', { name: only }) }}</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <p v-if="list.error.value && !list.data.value" class="note" role="status">
        {{ $t('egress.map.list.error') }}
        <button type="button" class="link" @click="list.load">{{ $t('common.retry') }}</button>
      </p>
      <p v-else-if="!list.data.value" class="note" role="status">{{ $t('common.loading') }}</p>
      <template v-else>
        <div v-if="SHOWN.length" role="table" :aria-label="$t('egress.map.list.title')">
          <div class="row hd" role="row">
            <span role="columnheader">{{ $t('egress.map.list.col.address') }}</span>
            <span role="columnheader">{{ $t('egress.map.list.col.who') }}</span>
            <span role="columnheader">{{ $t('egress.map.list.col.since') }}</span>
            <span role="columnheader">{{ $t('egress.map.list.col.bytes') }}</span>
            <span role="columnheader">{{ $t('egress.map.list.col.state') }}</span>
          </div>
          <div
            v-for="r in SHOWN"
            :key="`${r.destination} ${r.port} ${r.oneOff ? (r.oneOff.image ?? '?') : ''}`"
            class="row"
            role="row"
            data-testid="egress-row"
          >
            <span class="address" role="cell" :title="`${r.destination}:${r.port}`"
              >{{ r.class === 'internet' ? $t('egress.map.place.internet') : r.destination
              }}<template v-if="r.port">:{{ r.port }}</template></span
            >
            <span class="hm" role="cell" :title="r.who.join(', ')">{{ whoOf(r) }}</span>
            <span class="hm quiet" role="cell">{{ sinceOf(r) }}</span>
            <span class="hm quiet" role="cell">{{
              $t('egress.map.list.bytes', { sent: bytes(r.sent), received: bytes(r.received) })
            }}</span>
            <span :class="['state', r.state]" role="cell">
              <RouterLink v-if="r.alertId" :to="{ name: 'alert', params: { id: r.alertId } }">{{
                $t(`egress.map.list.stateOf.${r.state}`)
              }}</RouterLink>
              <template v-else>{{ $t(`egress.map.list.stateOf.${r.state}`) }}</template>
            </span>
          </div>
        </div>
        <p v-else class="note" data-testid="egress-no-match">
          {{ $t('egress.map.list.none') }}
          <button type="button" class="link" data-testid="egress-clear" @click="clearAll">
            {{ $t('egress.map.list.clear') }}
          </button>
        </p>
        <p v-if="list.data.value.truncated" class="note" data-testid="egress-truncated">
          {{
            $t('egress.map.list.truncated', {
              shown: SHOWN.length,
              total: list.data.value.total.toLocaleString('en'),
            })
          }}
        </p>
      </template>
      <EgressMarks :cluster-id="clusterId" :s="s" :size="size" @changed="emit('changed')" />
      <p class="note last">{{ $t('egress.map.list.forgotten') }}</p>
    </div>
  </details>
</template>

<style scoped>
.list {
  margin-top: 14px;
  padding: 0 24px;
  border-radius: 22px;
  background: var(--page-panel);
  box-shadow: var(--page-panel-shadow);
}
summary {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  font-size: 16px;
  font-weight: 650;
  list-style: none;
  cursor: pointer;
}
summary::-webkit-details-marker {
  display: none;
}
.n {
  font-weight: 500;
  color: var(--page-muted);
}
svg {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.caret {
  margin-left: auto;
  transition: transform 0.2s;
}
details[open] .caret {
  transform: rotate(180deg);
}
.inside {
  padding-bottom: 20px;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 2px 0 12px;
}
.search {
  position: relative;
  display: flex;
  flex: 1 1 240px;
  align-items: center;
  min-width: 0;
  max-width: 380px;
  color: var(--page-muted);
}
.search svg {
  position: absolute;
  left: 14px;
  pointer-events: none;
}
.search input {
  width: 100%;
  height: 44px;
  padding: 0 16px 0 40px;
  border-radius: 999px;
  background: var(--page-raised);
  font-size: 14px;
  color: var(--page-text);
}
.search input::placeholder {
  color: var(--page-muted);
}
.search input::-webkit-search-cancel-button {
  display: none;
}
/* The picker's own look is for the page behind the cards: here it is one of the row's pills. */
.tools :deep(.pick [data-testid^='filter-']) {
  min-height: 44px;
  padding: 0 16px 0 18px;
  border-radius: 999px;
  background: var(--page-raised);
  box-shadow: none;
}
.tools :deep(.pick [data-testid^='filter-']:hover) {
  background: var(--page-pill);
}
.seg {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: var(--page-pill);
}
.seg button {
  min-height: 38px;
  padding: 0 14px;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  color: var(--page-muted);
}
/* Touch screens: 44 px targets. */
@media (max-width: 1023px) {
  .seg button {
    min-height: 44px;
  }
}
.seg button[aria-pressed='true'] {
  background: var(--page-bg);
  color: var(--page-text);
}
.only {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  min-height: 44px;
  padding: 0 14px 0 18px;
  border-radius: 999px;
  background: var(--page-pill);
  font-size: 14px;
  font-weight: 600;
}
.only span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1.1fr) 90px 150px 84px;
  gap: 14px;
  align-items: center;
  min-height: 51px;
  border-top: 1px solid var(--page-hairline);
  font-size: 14px;
}
.row > * {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.hd {
  min-height: 34px;
  border-top: 0;
  font-size: 13px;
  color: var(--page-muted);
}
.address {
  font-family: var(--font-mono);
  font-size: 13px;
}
.quiet {
  color: var(--page-muted);
}
.state {
  font-weight: 600;
  color: var(--page-green-text);
}
.state.new {
  color: var(--page-amber-text);
}
.state.open {
  color: var(--page-red-text);
}
.state.never,
.state.shut {
  color: var(--page-muted);
}
.state a {
  text-decoration: underline;
}
.note {
  padding: 12px 0;
  border-top: 1px solid var(--page-hairline);
  color: var(--page-muted);
}
.last {
  padding-bottom: 0;
  border-top: 0;
  font-size: 13px;
}
.link {
  min-height: 44px;
  padding: 0 6px;
  font-weight: 600;
  color: var(--page-text);
}
.link:hover {
  text-decoration: underline;
}
button:focus-visible,
input:focus-visible,
a:focus-visible,
summary:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
[data-size='narrow'] .row {
  grid-template-columns: minmax(0, 1fr) auto;
  row-gap: 2px;
  padding: 9px 0;
}
[data-size='narrow'] .row > .hm,
[data-size='narrow'] .row.hd {
  display: none;
}
[data-size='narrow'] .search input {
  font-size: 16px;
}
[data-size='narrow'] .search {
  flex-basis: 100%;
  max-width: none;
}
[data-size='narrow'] .seg {
  flex-wrap: wrap;
  width: 100%;
  border-radius: 25px;
}
[data-size='narrow'] .seg button {
  flex: 1 1 auto;
  min-height: 44px;
}
@media (prefers-reduced-motion: reduce) {
  .caret {
    transition: none;
  }
}
</style>
