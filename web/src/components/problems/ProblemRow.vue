<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import type { OverviewProblem } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import CauseChain from '@/components/causes/CauseChain.vue';
import { problemChain } from '@/lib/cause-chain';
import { say } from '@/lib/causes';
import { formatWhen } from '@/lib/format';
import { problemLink } from '@/lib/overview';
import { problemSentence } from '@/lib/problems';
import { since } from '@/lib/time';

// One open problem (1.12.0, ADR-278): its cause as a small chain of circles, the cause's
// sentence, what it is (the alert or problem title, its object and cluster), how long, and a
// click anywhere opens the alert or the object (the sentence is the link, stretched over the
// row). `compact`: Needs attention's narrower form, the chain above the words.
const props = defineProps<{
  problem: OverviewProblem;
  clusterId: string;
  clusterName: string;
  compact?: boolean;
}>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const p = computed(() => props.problem);
const chain = computed(() => problemChain(p.value, (iso) => formatWhen(iso)));
const sentence = computed(() => {
  const l = problemSentence(p.value);
  return l ? say(tr, l) : null;
});
/** What the problem is about, in mono: the cause's subject, else the problem's object. */
const about = computed(() => {
  const a = p.value.causeAbout;
  if (a && a.kind !== 'alert') return a.name;
  const o = p.value.object;
  return o ? (o.namespace ? `${o.namespace}/${o.name}` : o.name) : null;
});
</script>

<template>
  <li
    :class="[
      'relative grid items-center gap-x-6 gap-y-3 hover:bg-surface-2',
      compact
        ? 'grid-cols-[minmax(0,1fr)_auto] px-3.5 py-3'
        : 'grid-cols-1 px-4 py-4 md:grid-cols-[minmax(0,28rem)_minmax(0,1fr)_auto] md:px-6',
    ]"
    :data-severity="p.severity"
    data-testid="problem-row"
  >
    <CauseChain
      :class="compact ? 'col-span-2' : ''"
      :chain="chain"
      :cluster-id="clusterId"
      size="sm"
      :severity="p.severity"
    />
    <div class="flex min-w-0 flex-col gap-1">
      <RouterLink
        :to="problemLink(p)"
        :class="[
          'font-semibold break-words text-text after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary',
          compact ? 'text-13 leading-snug' : 'text-16 leading-snug',
        ]"
        data-testid="problem-sentence"
        >{{ sentence ?? p.title }}</RouterLink
      >
      <p class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-12 text-text-muted">
        <span v-if="sentence">{{ p.title }}</span>
        <span v-else-if="p.why" class="break-words">{{ p.why }}</span>
        <span v-if="about && sentence" class="font-mono break-all">{{ about }}</span>
        <span v-if="!compact">· {{ clusterName }}</span>
        <span v-if="p.related"
          >· {{ $t('overview.attention.related', { n: p.related }, p.related) }}</span
        >
      </p>
    </div>
    <span
      :class="[
        'flex items-center gap-2 font-mono text-12 whitespace-nowrap text-text-muted',
        compact ? 'row-start-2 self-start' : 'max-md:justify-self-start',
      ]"
    >
      <span v-if="p.since" :title="p.since">{{ since(p.since) }}</span>
      <ArrowRight v-if="!compact" class="size-3.5" aria-hidden="true" />
    </span>
  </li>
</template>
