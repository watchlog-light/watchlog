<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowUp, Clock, TextAlignStart } from '@lucide/vue';
import type { LeadRow } from '@/lib/problem-leads';

// No proven cause (ADR-338): the best places to look, in place of the tiles.
defineProps<{ rows: LeadRow[] }>();
const ICON = { error: TextAlignStart, broke: Clock, change: ArrowUp };
</script>

<template>
  <ul class="flex flex-col gap-2" data-testid="problem-leads">
    <li
      v-for="r in rows"
      :key="r.kind"
      :class="['flex items-start gap-3 rounded-[14px] px-4 py-3', r.mono ? 'bg-pb-wash' : 'bg-bg']"
      :data-lead="r.kind"
      data-testid="problem-lead-row"
    >
      <span
        :class="[
          'flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-surface-1',
          r.mono ? 'text-pb-picked-ink' : 'text-text',
        ]"
        aria-hidden="true"
      >
        <component :is="ICON[r.kind]" class="size-4.5" />
      </span>
      <span class="flex min-w-0 flex-col">
        <span
          :class="['text-13 leading-normal', r.mono ? 'text-pb-picked-muted' : 'text-text-muted']"
          >{{ r.head }}</span
        >
        <span
          :class="[
            'text-[15px] leading-normal font-semibold text-text [overflow-wrap:anywhere]',
            r.mono && 'font-mono text-[14px] [font-variant-ligatures:none]',
          ]"
          >{{ r.say }}</span
        >
      </span>
    </li>
  </ul>
</template>
