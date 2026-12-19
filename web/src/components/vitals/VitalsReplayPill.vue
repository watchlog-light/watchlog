<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { RotateCcw } from '@lucide/vue';

// The replay's header pill (1.17.0, ADR-310): "Replay of <subject> · <start> to now" (or to when
// it resolved) and "Back to live"; on a phone the times go under the subject. The page lays it over its own controls, which keep their
// place, so the header's size never changes.
defineProps<{
  name: string;
  from: string;
  /** When it resolved; null: still open. */
  to: string | null;
}>();
defineEmits<{ back: [] }>();
</script>

<template>
  <div
    class="flex min-w-0 items-center gap-2.5 rounded-[10px] border border-border-strong bg-surface-1 py-1.5 pr-1.5 pl-3.5"
    role="group"
    :aria-label="
      $t('vitals.story.pill.label', { name, from, to: to ?? $t('vitals.story.pill.now') })
    "
    data-testid="vitals-replay-pill"
  >
    <RotateCcw class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
    <!-- On a phone the times take a second line, so the subject has the first to itself. -->
    <span
      class="flex min-w-0 items-baseline gap-1.5 text-13 max-sm:flex-col max-sm:items-start max-sm:gap-0"
    >
      <span class="flex max-w-full min-w-0 items-baseline gap-1.5">
        <span class="shrink-0 text-text-muted">{{ $t('vitals.story.pill.of') }}</span>
        <span class="truncate font-mono text-text" data-testid="vitals-replay-subject">{{
          name
        }}</span>
        <span class="shrink-0 text-text-muted max-sm:hidden" aria-hidden="true">·</span>
      </span>
      <span class="shrink-0 text-text-muted" data-testid="vitals-replay-span">{{
        to ? $t('vitals.story.pill.toThen', { from, to }) : $t('vitals.story.pill.toNow', { from })
      }}</span>
    </span>
    <button
      type="button"
      class="inline-flex min-h-9 shrink-0 items-center rounded-[7px] border border-border-strong bg-surface-2 px-3 text-13 font-medium text-text hover:border-text-subtle max-lg:min-h-11"
      data-testid="vitals-replay-back"
      @click="$emit('back')"
    >
      {{ $t('vitals.story.pill.back') }}
    </button>
  </div>
</template>
