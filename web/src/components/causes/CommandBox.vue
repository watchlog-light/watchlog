<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Check, Copy } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useCopy } from '@/composables/useCopy';
import type { Command } from '@/lib/remedy';

// One suggested command (ADR-328): its forms as buttons when it has several, the part to look at
// highlighted, and Copy, which takes the command alone.
const props = defineProps<{ commands: Command[]; head?: string }>();
const at = ref(0);
const command = computed(() => props.commands[at.value] ?? props.commands[0]!);
const parts = computed(() => {
  const { code, mark } = command.value;
  const i = mark ? code.lastIndexOf(mark) : -1;
  return i < 0 ? [code, '', ''] : [code.slice(0, i), mark!, code.slice(i + mark!.length)];
});
const { state, copy } = useCopy();
</script>

<template>
  <div class="overflow-hidden rounded-control bg-bg" data-testid="command">
    <div
      class="flex items-center justify-between gap-3 border-b border-border py-1.5 pr-1.5 pl-3.5"
    >
      <div v-if="commands.length > 1" class="flex gap-1" role="group">
        <button
          v-for="(c, i) in commands"
          :key="c.tab"
          type="button"
          :aria-pressed="i === at"
          :class="[
            'rounded-control px-2.5 py-1 text-12 font-medium max-lg:min-h-11',
            i === at ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
          ]"
          @click="at = i"
        >
          {{ $t(`causes.fix.tab.${c.tab}`) }}
        </button>
      </div>
      <span v-else class="min-w-0 text-12 text-text-muted">{{ head }}</span>
      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-control border border-border-strong bg-surface-2 px-2.5 py-1 text-12 font-medium text-text hover:bg-surface-3 max-lg:min-h-11"
        data-testid="command-copy"
        @click="copy(command.code)"
      >
        <Check v-if="state === 'copied'" class="size-3.5 text-ok-text" aria-hidden="true" />
        <Copy v-else class="size-3.5" aria-hidden="true" />
        <span aria-live="polite">{{
          state === 'copied'
            ? $t('common.copied')
            : state === 'failed'
              ? $t('common.copyFailed')
              : $t('common.copy')
        }}</span>
      </button>
    </div>
    <pre
      class="overflow-x-auto px-3.5 py-3 font-mono text-13 leading-relaxed text-text"
      tabindex="0"
    ><code>{{ parts[0] }}<span v-if="parts[1]" class="rounded-[4px] bg-primary-soft px-0.5 text-text ring-1 ring-primary-border">{{ parts[1] }}</span>{{ parts[2] }}</code></pre>
  </div>
</template>
