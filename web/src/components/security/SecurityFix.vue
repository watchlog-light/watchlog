<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { FixStep } from '@watchlog/security-words';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useCopy } from '@/composables/useCopy';
import type { Speaker } from '@/lib/security';
import WholeWords from './WholeWords.vue';

// One step of "How to fix it": a sentence, where to run its command, the command and Copy. The
// command is text and nothing else: a person copies it and runs it. `small`: in a scene's side box.
const props = defineProps<{ step: FixStep; s: Speaker; small?: boolean }>();
const emit = defineEmits<{ copied: [] }>();
const { t } = useI18n();
const { state, copy } = useCopy();
async function run(cmd: string) {
  await copy(cmd);
  if (state.value === 'copied') emit('copied');
}
const label = computed(() =>
  t(
    state.value === 'copied'
      ? 'security.fix.copied'
      : state.value === 'failed'
        ? 'security.fix.failed'
        : 'security.fix.copy',
  ),
);
</script>

<template>
  <li>
    <!-- A key's fingerprint is one long word. -->
    <p
      :class="[
        'leading-normal [overflow-wrap:anywhere] text-page-body',
        small ? 'text-[15px]' : 'text-16',
      ]"
    >
      {{ props.s.say(step.text) }}
    </p>
    <template v-if="step.cmd">
      <span v-if="step.where" class="mt-3 mb-1.5 block text-13 font-semibold text-page-muted">{{
        props.s.say(step.where)
      }}</span>
      <code
        class="block rounded-[12px] bg-sec-code px-3.5 py-3 font-mono text-14 leading-normal font-medium [overflow-wrap:anywhere] whitespace-pre-wrap text-page-text"
        data-testid="security-command"
        ><WholeWords :text="step.cmd" :most="24"
      /></code>
      <button
        type="button"
        :class="[
          'mt-2.5 min-h-11 rounded-full px-5 text-[15px] font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text',
          small
            ? 'bg-page-pill text-page-text hover:bg-page-secondary-hover'
            : 'bg-page-cta text-page-on-cta hover:opacity-90',
        ]"
        data-testid="security-copy"
        @click="run(step.cmd)"
      >
        <span aria-live="polite">{{ label }}</span>
      </button>
    </template>
  </li>
</template>
