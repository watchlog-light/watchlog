<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { AllClustersProblem, OverviewProblem } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import AcStatusIcon from '@/components/all-clusters/AcStatusIcon.vue';
import { stepIcon } from '@/lib/cause-chain';
import { headlineParts, possibleLine, problemCause, say } from '@/lib/causes';
import {
  causeChips,
  problemGroup,
  rowSentence,
  withWorkloads,
  workloadNames,
} from '@/lib/problems';

// Vitals' card (1.14.0): the selected problem, "Fix this first" when it is the first one (the
// same ranking as before), its cause's sentence with the cause's own words underlined in green,
// the chain as two chips, and "Open the problem". The sentence and the chips come from the
// problem's cluster's GET /problems answer (`detail`), the same words as the Problems page;
// until it comes, the likely cause's line or the problem's title.
const props = defineProps<{
  problem: AllClustersProblem;
  /** It is the first problem: "Fix this first". */
  first: boolean;
  /** The same problem from its cluster's GET /problems, with its cause's chain. */
  detail: OverviewProblem | null;
  /** "2 min", "3 h". */
  age: string;
}>();
const emit = defineEmits<{ open: [] }>();
const { t, te } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);

const cluster = computed(() => props.problem.places[0]!.cluster);
const name = computed(() => props.problem.subject?.name ?? null);

/**
 * The sentence: the cause's own headline, as the alert page words it ("Nothing proves one cause
 * for X. This one could explain it." when only possible causes are known), with the cause's
 * own words underlined when one is likely; the title when no cause is clear.
 */
const sentence = computed<{ text: string; parts: [string, string, string] | null }>(() => {
  const d = props.detail;
  if (d) {
    const group = problemGroup(d);
    const line = group === 'possible' || group === 'likely' ? rowSentence(d) : null;
    if (line) {
      const parts =
        group === 'likely' && d.causeHeadline
          ? headlineParts(tr, (k) => te(k), { headline: d.causeHeadline }, line)
          : null;
      return { text: say(tr, line), parts };
    }
    return { text: d.title, parts: null };
  }
  const c = problemCause(props.problem as unknown as OverviewProblem);
  return {
    text: c?.state === 'likely' && c.line[0] ? say(tr, c.line[0]) : props.problem.title,
    parts: null,
  };
});
const chips = computed(() => (props.detail ? causeChips(props.detail, stepIcon) : null));

/**
 * The possible causes the headline points at ("This one could explain it"), at most two, as
 * the alert page lists them: the object, then the fact when the fact doesn't name it.
 */
const possible = computed<{ name: string | null; fact: string }[]>(() => {
  const d = props.detail;
  if (!d || problemGroup(d) !== 'possible') return [];
  const names = workloadNames(d);
  return (d.possibleCauses ?? []).slice(0, 2).map((c) => {
    const { about, ...plain } = withWorkloads(possibleLine(c), names);
    const fact = say(tr, plain);
    return { name: about && !fact.includes(about) ? about : null, fact };
  });
});
</script>

<template>
  <section
    class="flex w-full max-w-[440px] flex-col gap-2 rounded-[12px] border border-border bg-surface-1 px-4 py-3 shadow-lg"
    :aria-label="$t('vitals.card.label')"
    data-testid="vitals-card"
  >
    <!-- One line: the chip, the object, its cluster and how long ago. The cluster's name takes the
         room the object's leaves, so the object's name is cut only when it alone doesn't fit. -->
    <div class="flex min-w-0 items-center gap-2 text-13 whitespace-nowrap">
      <span
        class="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-text"
        data-testid="vitals-card-chip"
      >
        <AcStatusIcon :status="problem.severity" />
        <span class="font-semibold">{{
          first ? $t('vitals.card.first') : $t(`allClusters.status.${problem.severity}`)
        }}</span>
      </span>
      <span v-if="name" class="min-w-0 truncate font-mono text-text" :title="name">{{ name }}</span>
      <span class="max-w-max min-w-0 grow basis-0 truncate text-text-muted" :title="cluster.name">{{
        cluster.name
      }}</span>
      <span class="-ml-1 shrink-0 text-text-muted">· {{ $t('vitals.card.ago', { age }) }}</span>
    </div>
    <p
      class="text-16 leading-snug font-semibold break-words text-text"
      data-testid="vitals-card-sentence"
    >
      <template v-if="sentence.parts"
        >{{ sentence.parts[0]
        }}<span
          class="underline decoration-primary decoration-[3px] underline-offset-[6px]"
          data-testid="vitals-card-key"
          >{{ sentence.parts[1] }}</span
        >{{ sentence.parts[2] }}</template
      >
      <template v-else>{{ sentence.text }}</template>
    </p>
    <ul
      v-if="possible.length"
      class="flex flex-col gap-1 text-13 leading-snug text-text-muted"
      data-testid="vitals-card-possible"
    >
      <li
        v-for="(c, i) in possible"
        :key="i"
        :class="[
          'break-words [@media(max-height:819px)]:line-clamp-2',
          i > 0 && '[@media(max-height:819px)]:hidden',
        ]"
        :title="c.name ? `${c.name} · ${c.fact}` : c.fact"
      >
        <span v-if="c.name" class="font-mono text-text">{{ c.name }} · </span>{{ c.fact }}
      </li>
    </ul>
    <!-- The chain's two chips and the buttons share a row when they fit. Under 820 px of screen
         height the chips give way (the sentence says the same), a second possible cause above too,
         and a possible cause keeps two lines (its whole fact in its title), so the map and the
         card fit. -->
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span
        v-if="chips"
        class="flex max-w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 [@media(max-height:819px)]:hidden"
        data-testid="vitals-card-chips"
      >
        <span
          class="rounded-md border border-critical/50 bg-surface-2 px-2 py-0.5 font-mono text-13 wrap-anywhere text-text"
          :title="chips.symptomTitle"
          >{{ chips.symptom }}</span
        >
        <span class="text-13 text-text-muted">{{ $t('causes.chip.because') }}</span>
        <span
          class="rounded-md bg-cause-soft px-2 py-0.5 font-mono text-13 wrap-anywhere text-text"
          >{{ say(tr, chips.root) }}</span
        >
      </span>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="inline-flex min-h-9 items-center rounded-control bg-text px-4 text-14 font-semibold text-bg hover:opacity-90 max-lg:min-h-11"
          data-testid="vitals-card-open"
          @click="emit('open')"
        >
          {{ $t('vitals.card.open') }}
        </button>
        <slot name="actions" />
      </div>
    </div>
  </section>
</template>
