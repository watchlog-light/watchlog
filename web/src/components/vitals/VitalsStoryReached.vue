<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { reachedAt, thingName, type VitalsStory } from '@/lib/vitals-story';

// "This problem reached" (1.17.0, ADR-310): the numbered things the story has reached by the
// step shown, with when each started, and the footer. Its height is fixed (176 px), like the
// step box beside it. On a phone it folds into one line under the step box.
const props = defineProps<{
  story: VitalsStory;
  step: number;
  clock: (ms: number) => string;
  /** A phone: one line, "Reached 3: orders.service, invoices.service, nginx". */
  folded?: boolean;
}>();
const { t } = useI18n();

const reached = computed(() => {
  const at = reachedAt(props.story);
  return props.story.things
    .filter((th) => (at.get(th.n) ?? Infinity) <= props.step)
    .map((th) => ({
      n: th.n,
      name: thingName(th),
      time: th.since ? props.clock(Date.parse(th.since)) : '',
    }));
});
/** Three rows fit beside the footer: past three, where it started and the two latest. */
const rows = computed(() =>
  reached.value.length > 3 ? [reached.value[0]!, ...reached.value.slice(-2)] : reached.value,
);
const line = computed(() =>
  reached.value.length
    ? t('vitals.story.reached.line', {
        n: reached.value.length,
        names: reached.value.map((r) => r.name).join(', '),
      })
    : t('vitals.story.reached.none'),
);
</script>

<template>
  <p
    v-if="folded"
    class="mt-2 truncate text-13 text-text-muted"
    :title="line"
    data-testid="vitals-story-reached"
  >
    {{ line }}
  </p>
  <section
    v-else
    class="flex h-[176px] min-w-[220px] flex-[0_1_300px] flex-col gap-2 overflow-hidden rounded-[10px] border border-border bg-surface-1 px-4 py-3.5 text-13"
    :aria-label="$t('vitals.story.reached.title')"
    data-testid="vitals-story-reached"
  >
    <h3 class="text-13 font-semibold text-text">{{ $t('vitals.story.reached.title') }}</h3>
    <ol class="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      <li
        v-for="r in rows"
        :key="r.n"
        class="flex min-w-0 items-center gap-2"
        data-testid="vitals-story-reached-item"
      >
        <span
          class="grid size-[18px] shrink-0 place-items-center rounded-full border-[1.5px] border-critical text-12 leading-none font-bold text-critical-text"
          aria-hidden="true"
          >{{ r.n }}</span
        >
        <span class="min-w-0 truncate font-mono text-12 text-text">{{ r.name }}</span>
        <span class="ml-auto shrink-0 font-mono text-12 text-text-subtle">{{ r.time }}</span>
      </li>
    </ol>
    <p class="mt-auto text-12 text-text-subtle">{{ $t('vitals.story.reached.footer') }}</p>
  </section>
</template>
