<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import type { CauseCheck } from '@watchlog/api-types';
import { computed, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { checkShort, checksSummary, say } from '@/lib/causes';
import CauseChecks from './CauseChecks.vue';
import { CHECK_STATUS } from './causeIcons';

// "What we checked", always in view (1.12.0, ADR-278): a strip of small round status icons,
// one per check with a short label (explains it: info; a lead: warning; fine: ok; couldn't
// run or doesn't apply: neutral), and "Show what each found", which opens the full list.
const props = defineProps<{
  checks: CauseCheck[];
  /** Open at first: when no cause is clear, what was checked is the answer. */
  open?: boolean;
  /** A resolved alert's likely cause: "explained it". */
  resolved?: boolean;
}>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const shown = ref(!!props.open);
const listId = useId();
const summary = computed(() =>
  checksSummary(props.checks, props.resolved)
    .map((l) => say(tr, l))
    .join(', '),
);
</script>

<template>
  <section
    class="flex flex-col gap-4 border-t border-border pt-5"
    :aria-labelledby="`${listId}-title`"
    data-testid="cause-checks"
    :data-open="shown ? 'true' : 'false'"
  >
    <div class="flex flex-wrap items-center gap-x-10 gap-y-4">
      <div class="flex min-w-48 flex-[1_1_12rem] flex-col gap-0.5">
        <h3 :id="`${listId}-title`" class="text-14 font-semibold text-text">
          {{ $t('causes.panel.checks') }}
        </h3>
        <p class="text-13 text-text-muted" data-testid="cause-checks-summary">{{ summary }}</p>
        <button
          type="button"
          class="mt-1 inline-flex w-fit items-center gap-1 text-13 font-medium text-link hover:underline max-lg:min-h-11"
          :aria-expanded="shown ? 'true' : 'false'"
          :aria-controls="listId"
          data-testid="cause-checks-toggle"
          @click="shown = !shown"
        >
          {{ shown ? $t('causes.panel.hideChecks') : $t('causes.panel.showChecks') }}
          <ArrowRight
            :class="['size-3.5 transition-transform', shown ? 'rotate-90' : '']"
            aria-hidden="true"
          />
        </button>
      </div>
      <ul class="flex flex-[3_1_30rem] flex-wrap gap-x-1.5 gap-y-3.5" data-testid="cause-strip">
        <li
          v-for="(c, i) in checks"
          :key="i"
          class="flex w-21 flex-col items-center gap-1.5 text-center"
          :data-result="c.result"
          data-testid="cause-strip-item"
        >
          <span
            :class="[
              'flex size-9.5 items-center justify-center rounded-full',
              CHECK_STATUS[c.result].circle,
            ]"
            aria-hidden="true"
          >
            <component
              :is="CHECK_STATUS[c.result].icon"
              :class="['size-4', CHECK_STATUS[c.result].icon_]"
              :stroke-width="1.8"
            />
          </span>
          <span
            :class="[
              'text-12 leading-tight break-words',
              c.result === 'explains' ? 'text-text' : 'text-text-muted',
            ]"
          >
            <span class="sr-only">{{ $t(`causes.panel.checkResult.${c.result}`) }}: </span
            >{{ say(tr, checkShort(c)) }}</span
          >
        </li>
      </ul>
    </div>
    <div v-show="shown" :id="listId">
      <CauseChecks :checks="checks" :resolved="resolved" list-only />
    </div>
  </section>
</template>
