<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { bigNumber, pluralOf, sevText, textValues, TONE } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// Small cards for what is healthy (1.6, ADR-252; the design's "Everything else"): one big
// number, one sentence, one thin bar with its legend. A card's number turns amber or red
// with a finding; each opens its view in a drawer.
type Cards = PanelOf<'summaries'>;
defineProps<{ cards: Cards['cards'] }>();
const emit = defineEmits<{ open: [view: string] }>();
const { t } = useI18n();
void t;
/** The count a sentence agrees with ("1 instance", "2 instances"). */
</script>

<template>
  <div
    :class="[
      'grid gap-[18px] md:grid-cols-2',
      cards.length === 3 ? 'xl:grid-cols-3' : cards.length >= 4 ? 'xl:grid-cols-4' : '',
    ]"
    data-testid="summary-cards"
  >
    <button
      v-for="c in cards"
      :id="`card-${c.id}`"
      :key="c.id"
      type="button"
      class="flex min-w-0 [scroll-margin-top:calc(var(--app-bar-h,64px)+8px)] flex-col gap-1.5 rounded-[18px] bg-page-panel px-[22px] py-5 text-left shadow-page-panel hover:bg-page-raised"
      data-testid="summary-card"
      :data-id="c.id"
      :data-severity="c.severity ?? ''"
      @click="emit('open', c.open)"
    >
      <span class="app-eyebrow">{{ $t(c.titleKey) }}</span>
      <!-- One line: the number never shrinks or wraps; its words are cut, whole in the title. -->
      <span class="flex min-w-0 items-baseline gap-[9px]" data-testid="summary-number">
        <span
          v-if="c.value !== null"
          class="shrink-0 text-[34px] leading-[1.2] font-bold tracking-[-0.02em] whitespace-nowrap tabular-nums"
          :style="{ color: sevText(c.severity) }"
          >{{ bigNumber(c.value, c.unit).n
          }}<span v-if="bigNumber(c.value, c.unit).u" class="text-[22px]">{{
            bigNumber(c.value, c.unit).u
          }}</span></span
        >
        <span
          class="line-clamp-2 min-w-0 text-[15px] leading-[1.2] font-medium text-page-muted"
          :class="c.value === null ? 'leading-[41px]' : ''"
          :title="$t(c.words.key, textValues(c.words.values), pluralOf(c.words.values, c.value))"
          >{{
            $t(c.words.key, textValues(c.words.values), pluralOf(c.words.values, c.value))
          }}</span
        >
      </span>
      <span class="text-14 leading-[1.45] text-page-muted">{{
        $t(c.text.key, textValues(c.text.values), pluralOf(c.text.values))
      }}</span>
      <div
        v-if="c.bar.length"
        class="mt-2 flex h-2 gap-0.5 overflow-hidden rounded-[4px]"
        aria-hidden="true"
      >
        <span
          v-for="(b, i) in c.bar"
          :key="i"
          :style="{ flex: b.share, background: TONE[b.tone] }"
        />
      </div>
      <div
        v-if="c.legend.length"
        class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-12 text-page-muted"
      >
        <span v-for="(l, i) in c.legend" :key="i"
          ><span
            :style="{ color: l.tone === 'grey' ? 'var(--page-legend)' : TONE[l.tone] }"
            aria-hidden="true"
            >●</span
          >
          {{ $t(l.text.key, textValues(l.text.values), pluralOf(l.text.values)) }}</span
        >
      </div>
    </button>
  </div>
</template>
