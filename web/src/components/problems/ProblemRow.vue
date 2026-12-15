<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, Search } from '@lucide/vue';
import type { OverviewProblem } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { problemChain, stepIcon } from '@/lib/cause-chain';
import { say } from '@/lib/causes';
import { problemLink } from '@/lib/overview';
import {
  causeChips,
  leadSentence,
  problemGroup,
  rowSentence,
  shortName,
  workloadNames,
} from '@/lib/problems';
import { since } from '@/lib/time';
import { CHAIN_ICON } from '@/components/causes/causeIcons';

// One row of the Problems page (1.13, ADR-286): the whole row is the link (the alert, else
// the object's page, which shows the same panel). A likely cause: a small neutral icon, the
// cause's sentence, the chain as two chips ("legacy-importer because exits with code 1"),
// "N alerts, one cause" when it stands for several, the alert's name and the cluster, its age.
// A lead or no clear cause: a lighter, shorter row. Pods are named by their workload; the full
// name is in the chip's title. Nothing is cut short: every text wraps.
const props = defineProps<{
  problem: OverviewProblem;
  /** The other problems with the same cause on the same subject (merged into this row). */
  others?: OverviewProblem[];
  clusterName: string;
}>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const p = computed(() => props.problem);
const group = computed(() => problemGroup(p.value));
const count = computed(() => 1 + (props.others?.length ?? 0));

const lead = computed(() => (group.value === 'possible' ? leadSentence(p.value) : null));
const sentence = computed(() => {
  const s =
    lead.value ??
    (group.value === 'possible' || group.value === 'likely' ? rowSentence(p.value) : null);
  return s ? say(tr, s) : p.value.title;
});
const chips = computed(() => causeChips(p.value, stepIcon));
const icon = computed(() => problemChain(p.value, (iso) => iso).nodes[0]?.icon ?? 'alert');
/** The alert's name (its rule), else the problem's own title. */
const what = computed(() =>
  p.value.causeAbout?.kind === 'alert' ? p.value.causeAbout.name : p.value.title,
);
/**
 * A lead's "possibly redis", by where its first possible cause would start. When the sentence
 * already starts with that name, the alert's name says more ("Job failed", "1 more lead").
 */
const possibly = computed(() => {
  const c = p.value.possibleCauses ?? [];
  const where = c[0]?.where?.name;
  if (!where) return null;
  const name = workloadNames(p.value).get(where) ?? where;
  const more = c.length - 1;
  if (lead.value?.about === name)
    return [what.value, ...(more ? [t('problems.row.moreLeads', { n: more }, more)] : [])].join(
      ' · ',
    );
  return more
    ? t('problems.row.possiblyMore', { name, n: more }, more)
    : t('problems.row.possibly', { name });
});
const others = computed(() => (props.others ?? []).map((o) => o.title).join(', '));
const fullName = computed(() => {
  const first = p.value.causeChain?.[0]?.object;
  return first && shortName(first) !== first.name ? first.name : null;
});

const LINK =
  'grid items-start gap-x-4 rounded-control hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';
</script>

<template>
  <li :data-severity="p.severity" :data-group="group" data-testid="problem-row">
    <!-- Knows why: the full row. -->
    <RouterLink
      v-if="group === 'likely'"
      :to="problemLink(p)"
      :class="[
        LINK,
        'grid-cols-[2.25rem_minmax(0,1fr)_auto] px-2 py-4 sm:grid-cols-[2.75rem_minmax(0,1fr)_auto] sm:py-4.5',
      ]"
      data-testid="problem-link"
    >
      <span
        class="flex size-9 items-center justify-center rounded-full bg-cause-soft sm:size-11"
        aria-hidden="true"
      >
        <component :is="CHAIN_ICON[icon]" class="size-4 text-text sm:size-5" :stroke-width="1.8" />
      </span>
      <span class="flex min-w-0 flex-col gap-2">
        <span
          class="text-14 leading-snug font-semibold break-words text-text sm:text-16"
          data-testid="problem-sentence"
          >{{ sentence }}</span
        >
        <span
          v-if="chips"
          class="flex flex-wrap items-center gap-x-1.75 gap-y-1.5"
          data-testid="problem-chips"
        >
          <span
            class="rounded-md border border-border bg-surface-2 px-2 py-0.5 font-mono text-12 wrap-anywhere text-text"
            :title="
              chips.symptomTitle
                ? $t('problems.row.fullName', { name: chips.symptomTitle })
                : undefined
            "
            data-testid="problem-chip-symptom"
            >{{ chips.symptom }}</span
          >
          <span class="text-12 text-text-muted">{{ $t('causes.chip.because') }}</span>
          <span
            class="rounded-md bg-cause-soft px-2 py-0.5 font-mono text-12 wrap-anywhere text-text"
            data-testid="problem-chip-root"
            >{{ say(tr, chips.root) }}</span
          >
          <span
            v-if="count > 1"
            class="rounded-full border border-border px-2 py-px text-12 text-text-muted"
            :title="$t('problems.row.mergedLabel', { list: others })"
            data-testid="problem-merged"
            >{{ $t('problems.row.merged', { n: count }) }}</span
          >
        </span>
        <span class="flex flex-wrap gap-x-1.5 text-12 text-text-muted">
          <span class="break-words">{{ what }}</span>
          <span aria-hidden="true">·</span>
          <span>{{ clusterName }}</span>
          <span v-if="fullName" class="sr-only">{{
            $t('problems.row.fullName', { name: fullName })
          }}</span>
        </span>
      </span>
      <span
        class="flex items-center gap-2 pt-0.5 font-mono text-12 whitespace-nowrap text-text-muted"
      >
        <span v-if="p.since" :title="p.since">{{ since(p.since) }}</span>
        <ArrowRight class="size-3.5" aria-hidden="true" />
      </span>
    </RouterLink>

    <!-- A lead or no clear cause: lighter and shorter. -->
    <RouterLink
      v-else
      :to="problemLink(p)"
      :class="[LINK, 'grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3.5 px-2 py-3.25']"
      data-testid="problem-link"
    >
      <span
        :class="[
          'flex size-8 items-center justify-center rounded-full border border-dashed',
          group === 'possible' ? 'border-warning/50' : 'border-border-strong',
        ]"
        aria-hidden="true"
      >
        <Search
          v-if="group === 'possible'"
          class="size-3.5 text-warning-text"
          :stroke-width="1.8"
        />
        <component
          :is="CHAIN_ICON.checks"
          v-else
          class="size-3.5 text-text-muted"
          :stroke-width="1.8"
        />
      </span>
      <!-- One line on a wide screen, as in the design: the sentence, then where to look. -->
      <span
        class="flex min-w-0 flex-col gap-0.5 md:flex-row md:items-baseline md:justify-between md:gap-6"
      >
        <span
          class="min-w-0 text-14 leading-snug break-words text-text"
          data-testid="problem-sentence"
          >{{ sentence }}</span
        >
        <span
          class="flex flex-wrap gap-x-1.5 text-12 text-text-muted md:max-w-[45%] md:shrink-0 md:justify-end md:text-right"
          data-testid="problem-meta"
        >
          <span v-if="possibly">{{ possibly }}</span>
          <span v-else-if="p.causeState === 'none' && p.causeChecked !== undefined">{{
            $t('problems.row.checked', { n: p.causeChecked }, p.causeChecked)
          }}</span>
          <span v-else-if="p.why" class="break-words">{{ p.why }}</span>
          <span
            v-if="possibly || (p.causeState === 'none' && p.causeChecked !== undefined) || p.why"
            aria-hidden="true"
            >·</span
          >
          <span>{{ clusterName }}</span>
        </span>
      </span>
      <span class="flex items-center gap-2 font-mono text-12 whitespace-nowrap text-text-muted">
        <span v-if="p.since" :title="p.since">{{ since(p.since) }}</span>
        <ArrowRight class="size-3.5" aria-hidden="true" />
      </span>
    </RouterLink>
  </li>
</template>
