<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Check as CheckIcon, CircleCheck, CircleMinus, Copy, Sparkles } from '@lucide/vue';
import type { CauseCheck, WhatChanged, WhatChangedStory } from '@watchlog/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import CauseChecks from '@/components/causes/CauseChecks.vue';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import { useCopy } from '@/composables/useCopy';
import { causeLine, checkLine, headlineLine, say } from '@/lib/causes';
import { askCall, hhmm } from '@/lib/what-changed';
import {
  changeCauseText,
  episodeLabel,
  orderedChecks,
  storyAsText,
} from '@/lib/what-changed-story';
import { byFirst, callsOf, headline, partsText, secondSentence } from '@/lib/what-changed-verdict';

// "Why WatchLog thinks so": every check that ran, the ones that found something first (green),
// the rest after (grey); the evidence (every check with its facts), the story as text, and the
// MCP call that gives your AI the same answer.
const props = defineProps<{
  answer: WhatChanged & { story: WhatChangedStory };
  clusterName: string;
}>();
/** The evidence open: the verdict's "Open the evidence" sets it through v-model:evidence. */
const evidence = defineModel<boolean>('evidence', { default: false });
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? t(k, v ?? {}) : t(k, v ?? {}, n);

const story = computed(() => props.answer.story);
const ep = computed(() => props.answer.episodes[props.answer.episode] ?? null);
const checks = computed(() =>
  orderedChecks(story.value.checks).filter((c) => c.result !== 'not_run'),
);
const found = (c: Pick<CauseCheck, 'result'>) => c.result === 'explains' || c.result === 'possible';
const checkText = (c: Pick<CauseCheck, 'topic' | 'code' | 'facts'>) => {
  const l = checkLine(c);
  return { what: say(tr, l.what), result: say(tr, l.result) };
};

const ask = ref(false);
const { state: copyState, copy } = useCopy();
const likely = computed(() => props.answer.cause.likely);
const causeText = computed(() => {
  if (story.value.cause.state === 'likely' && likely.value) {
    return `${say(tr, headlineLine(likely.value))} ${say(tr, causeLine(likely.value))}`.trim();
  }
  if (story.value.cause.state === 'change' && story.value.cause.change) {
    return changeCauseText(story.value.cause.change, tr, hhmm);
  }
  return '';
});
function copyText() {
  const e = ep.value;
  const label = e ? episodeLabel(e, Date.now(), tr, hhmm) : '';
  const first = byFirst(story.value.rows)[0];
  const sentence = first
    ? `${headline(first, story.value.change, !!e?.to, tr)} ${partsText(
        secondSentence(story.value.rows, callsOf(story.value), tr, !!e?.to),
      )}`
    : '';
  void copy(storyAsText(story.value, label, sentence, causeText.value, tr));
}
const askText = computed(() =>
  props.answer.cause.subject
    ? askCall(props.answer.cause.subject, props.clusterName)
    : `get_what_changed(cluster: ${JSON.stringify(props.clusterName)}, from: ${Math.floor(Date.parse(ep.value?.from ?? props.answer.window.from) / 1000)})`,
);
watch(
  () => props.answer.episode,
  () => {
    evidence.value = false;
    ask.value = false;
  },
);
</script>

<template>
  <section
    class="min-w-0 overflow-hidden rounded-2xl border border-page-hairline bg-page-panel"
    aria-labelledby="wc-why-title"
    data-testid="wc-why"
  >
    <div class="px-5 pt-4.5 pb-3">
      <h2 id="wc-why-title" class="text-16 font-bold tracking-[-0.01em] text-page-text">
        {{ $t('whatChanged.ep.why.title') }}
      </h2>
      <p class="text-[12.5px] text-page-muted">{{ $t('whatChanged.ep.why.sub') }}</p>
    </div>
    <p
      v-if="!checks.length"
      class="border-t border-page-hairline px-5 py-3 text-13 text-page-muted"
      data-testid="wc-why-none"
    >
      {{ $t('whatChanged.ep.why.none') }}
    </p>
    <ul v-else data-testid="wc-why-checks">
      <li
        v-for="(c, i) in checks"
        :key="i"
        class="flex items-start gap-3 border-t border-page-hairline px-5 py-2.75"
        :data-result="c.result"
        data-testid="wc-why-check"
      >
        <CircleCheck
          v-if="found(c)"
          class="mt-0.5 size-3.75 shrink-0 text-wc-green"
          aria-hidden="true"
        />
        <CircleMinus v-else class="mt-0.5 size-3.75 shrink-0 text-page-faint" aria-hidden="true" />
        <span class="flex min-w-0 flex-col">
          <span
            :class="[
              'text-14 font-medium [overflow-wrap:anywhere]',
              found(c) ? 'text-page-text' : 'text-page-muted',
            ]"
            >{{ checkText(c).what }}</span
          >
          <span class="text-[12.5px] text-page-muted [overflow-wrap:anywhere]">{{
            checkText(c).result
          }}</span>
        </span>
      </li>
    </ul>
    <div class="flex flex-wrap gap-2 border-t border-page-hairline px-5 py-3.5">
      <button
        type="button"
        class="inline-flex min-h-9 items-center justify-center rounded-[9px] border border-page-hairline px-3.5 text-13 font-medium text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11"
        :aria-expanded="evidence"
        data-testid="wc-why-evidence"
        @click="evidence = !evidence"
      >
        {{ evidence ? $t('whatChanged.why.hideEvidence') : $t('whatChanged.why.evidence') }}
      </button>
      <button
        type="button"
        class="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-[9px] border border-page-hairline px-3.5 text-13 font-medium text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11"
        data-testid="wc-why-copy"
        @click="copyText"
      >
        <component
          :is="copyState === 'copied' ? CheckIcon : Copy"
          class="size-3.5"
          aria-hidden="true"
        />
        {{ copyState === 'copied' ? $t('whatChanged.why.copied') : $t('whatChanged.why.copy') }}
      </button>
      <button
        type="button"
        class="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-[9px] border border-page-hairline px-3.5 text-13 font-medium text-page-text hover:bg-page-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page-text max-lg:min-h-11"
        :aria-expanded="ask"
        data-testid="wc-why-ask"
        @click="ask = !ask"
      >
        <Sparkles class="size-3.5" aria-hidden="true" />
        {{ $t('whatChanged.why.ask') }}
      </button>
    </div>
    <div
      v-if="evidence"
      class="border-t border-page-hairline px-5 py-3.5"
      data-testid="wc-why-evidence-body"
    >
      <CauseChecks :checks="story.checks" open />
    </div>
    <div v-if="ask" class="flex flex-col gap-1.5 border-t border-page-hairline px-5 py-3.5">
      <span class="text-13 text-page-muted">{{ $t('whatChanged.why.askHint') }}</span>
      <CodeBlock :code="askText" :label="$t('whatChanged.why.ask')" wrap />
    </div>
  </section>
</template>
