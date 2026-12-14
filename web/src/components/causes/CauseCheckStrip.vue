<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import type { CauseCheck } from '@watchlog/api-types';
import { computed, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { checkShort, checksSummary, say } from '@/lib/causes';
import CauseChecks from './CauseChecks.vue';
import { CHECK_STATUS } from './causeIcons';

// "What we checked", always in view (1.12.0, ADR-278; one row since 1.13, ADR-286): the title
// and "Show what each found" (it opens the full list), then one small round status icon per
// check with its short label beside it (explains it: neutral; a lead: warning; fine: ok;
// couldn't run or doesn't apply: faint), and at the end the MCP tool that gets the same
// evidence.
const props = defineProps<{
  checks: CauseCheck[];
  /** Open at first: when no cause is clear, what was checked is the answer. */
  open?: boolean;
  /** A resolved alert's likely cause: "explained it". */
  resolved?: boolean;
  /** The MCP tool that gives the same answer (explain_alert, explain_problem). */
  tool?: string;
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
    <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div class="flex min-w-44 flex-[0_1_14rem] flex-col gap-0.5">
        <h3 :id="`${listId}-title`" class="text-14 font-semibold text-text">
          {{ $t('causes.panel.checks') }}
        </h3>
        <p class="sr-only" data-testid="cause-checks-summary">{{ summary }}</p>
        <button
          type="button"
          class="inline-flex w-fit items-center gap-1 text-13 font-medium text-link hover:underline max-lg:min-h-11"
          :aria-expanded="shown ? 'true' : 'false'"
          :aria-controls="listId"
          :title="summary"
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
      <ul class="flex flex-wrap items-center gap-x-5 gap-y-2.5" data-testid="cause-strip">
        <li
          v-for="(c, i) in checks"
          :key="i"
          class="flex items-center gap-2.5"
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
          <span
            :class="[
              'text-13 leading-tight break-words',
              c.result === 'not_applicable' ? 'text-text-muted' : 'text-text',
            ]"
          >
            <span class="sr-only">{{ $t(`causes.panel.checkResult.${c.result}`) }}: </span
            >{{ say(tr, checkShort(c)) }}</span
          >
        </li>
      </ul>
      <span v-if="tool" class="text-12 text-text-muted @3xl:ml-auto" data-testid="cause-tool"
        >{{ $t('causes.panel.tool') }} <code class="font-mono text-text">{{ tool }}</code></span
      >
    </div>
    <div v-show="shown" :id="listId">
      <CauseChecks :checks="checks" :resolved="resolved" list-only />
    </div>
  </section>
</template>
