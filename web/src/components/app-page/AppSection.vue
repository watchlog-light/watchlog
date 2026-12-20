<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import type { PageData, SectionDef } from '@/apps/types';
import type { DrawerRef } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';
import type { PanelLink } from '@/lib/service-links';
import CausesList from './CausesList.vue';
import FlowDiagram from './FlowDiagram.vue';
import SectionHeader from './SectionHeader.vue';
import StateRows from './StateRows.vue';
import SummaryCards from './SummaryCards.vue';

// One numbered section of an application page (1.7; docs/dev/application-page.md): the header
// ("01 Where requests go · from each site to …") and the block its definition names, fed by the
// page's panel of that kind (or the one with the definition's panel id). Every row, node and
// card opens a drawer through `open`.
type Cards = PanelOf<'summaries'>['cards'];
const props = defineProps<{
  def: SectionDef;
  index: string;
  page: PageData;
  window: [number, number];
  type: string;
  /** Cards with a critical finding: under the causes, beside what they explain. */
  upCards: Cards;
  /** The other cards: the cards section. */
  restCards: Cards;
}>();
const emit = defineEmits<{
  open: [d: DrawerRef, siblings?: string[]];
  /** A cause that names a workload or a container: its page (1.22.1). */
  go: [l: PanelLink];
}>();

const flow = computed(() =>
  props.def.kind === 'flow' ? props.page.panel('sankey', props.def.panel) : undefined,
);
const rows = computed(() =>
  props.def.kind === 'rows' ? props.page.panel('rows', props.def.panel) : undefined,
);
const causes = computed(() =>
  props.def.kind === 'causes' ? props.page.panel('causes', props.def.panel) : undefined,
);

function openFlow(side: 'left' | 'middle' | 'right', nodeId: string) {
  if (props.def.kind !== 'flow' || !flow.value) return;
  const tab = props.def.open[side];
  if (!tab) return;
  const list = flow.value[side] ?? [];
  emit(
    'open',
    { kind: 'item', tab, id: nodeId },
    list.filter((n) => n.link).map((n) => `${tab}:${n.id}`),
  );
}
function openRow(id: string) {
  if (props.def.kind !== 'rows') return;
  const tab = props.def.item;
  emit(
    'open',
    { kind: 'item', tab, id },
    (rows.value?.rows ?? []).map((x) => `${tab}:${x.id}`),
  );
}
function openCause(causeId: string) {
  const l = causes.value?.items.find((x) => x.id === causeId)?.link;
  if (!l) return;
  if (l.kind === 'item') emit('open', { kind: 'item', tab: l.tab, id: l.id });
  // Traefik's "No server up" names the backend (api): it opened nothing before 1.22.1.
  else if (l.kind === 'workload' || l.kind === 'container') emit('go', l as PanelLink);
}
const openView = (tab: string) => emit('open', { kind: 'view', tab });
const shortKey = computed(() =>
  props.def.kind === 'causes' && props.def.shortKey
    ? props.def.shortKey
    : (id: string) => `integrations.${props.type}.page.causes.${id}.short`,
);
</script>

<template>
  <section
    :id="`sec-${def.id}`"
    class="flex min-w-0 [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-3.5"
    :aria-labelledby="`h-${def.id}`"
    :data-section="def.kind"
  >
    <SectionHeader
      :id="`h-${def.id}`"
      :index="index"
      :title="$t(def.titleKey)"
      :subtitle="def.subKey ? $t(def.subKey) : undefined"
      :hint="def.hintKey ? $t(def.hintKey) : undefined"
    />
    <FlowDiagram
      v-if="def.kind === 'flow' && flow"
      :panel="flow"
      :columns="def.columns"
      :ribbon-key="def.ribbonKey"
      :failed-key="def.failedKey"
      :aria-key="def.ariaKey"
      @open="openFlow"
    />
    <StateRows
      v-else-if="def.kind === 'rows' && rows"
      :panel="rows"
      :none-key="def.noneKey"
      @open="openRow"
      @all="def.all && openView(def.all)"
    />
    <template v-else-if="def.kind === 'causes'">
      <CausesList
        v-if="causes"
        :panel="causes"
        :window="window"
        :short-key="shortKey"
        @open="openCause"
      />
      <SummaryCards v-if="upCards.length" :cards="upCards" class="!grid-cols-1" @open="openView" />
    </template>
    <SummaryCards v-else-if="def.kind === 'cards'" :cards="restCards" @open="openView" />
    <component
      :is="def.component"
      v-else-if="def.kind === 'custom'"
      :page="page"
      :window="window"
      @open="(d: DrawerRef, s?: string[]) => emit('open', d, s)"
    />
  </section>
</template>
