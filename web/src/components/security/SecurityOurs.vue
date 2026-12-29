<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecurityAnswer, SecurityOurs } from '@watchlog/api-types';
import type { SecurityArea } from '@watchlog/security-words';
import { ChevronDown } from '@lucide/vue';
import { computed, ref, shallowRef, watch } from 'vue';
import { api } from '@/api/client';
import { oursOf, type Ours, type Speaker } from '@/lib/security';

// What the team said is theirs, or on purpose (ADR-352), below the findings: read when it is
// opened, and each can be taken back. What was marked isn't gone, so the page always counts it.
const props = defineProps<{
  clusterId: string;
  answer: SecurityAnswer;
  s: Speaker;
  now: number;
  can: boolean;
  busy: boolean;
  /** Only what is about this area. */
  area: SecurityArea;
}>();
defineEmits<{ undo: [ids: string[]] }>();
/** This many are enough to find the last one; the rest are one press away. */
const FIRST = 10;
const open = ref(false);
const all = ref(false);
const failed = ref(false);
const ours = shallowRef<SecurityOurs | null>(null);
const checks = computed(() => props.answer.checks.filter((c) => c.area === props.area));
const count = computed(() => checks.value.reduce((n, c) => n + (c.ours ?? 0), 0));
const list = computed<Ours[]>(() => {
  if (!ours.value) return [];
  const its = new Set<string>(checks.value.map((c) => c.code));
  const items = ours.value.items.filter((x) => its.has(x.code));
  return oursOf(props.s, props.answer, { ...ours.value, items }, props.now);
});
const shown = computed(() => (all.value ? list.value : list.value.slice(0, FIRST)));

async function load() {
  failed.value = false;
  const id = props.clusterId;
  try {
    const got = await api<SecurityOurs>(`/security/ours?cluster=${id}`);
    if (props.clusterId === id) ours.value = got;
  } catch {
    failed.value = true;
  }
}
watch(
  () => [open.value, props.clusterId, props.answer.ours] as const,
  ([isOpen, id], before) => {
    if (before && before[1] !== id) ours.value = null;
    if (isOpen) void load();
  },
);
</script>

<template>
  <details
    v-if="count"
    class="group"
    data-testid="security-marked"
    @toggle="open = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary
      class="flex min-h-14 cursor-pointer items-center gap-4.5 text-16 font-semibold text-page-body"
    >
      <span class="size-3 flex-none rounded-full border-2 border-page-green" aria-hidden="true" />
      <span>{{ $t('security.answers.count', count) }}</span>
      <ChevronDown
        class="ml-auto size-5 flex-none text-page-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
        aria-hidden="true"
      />
    </summary>
    <p v-if="failed" class="pb-4 pl-7.5 text-[15px] text-page-muted max-md:pl-0" role="alert">
      {{ $t('security.answers.failedList') }}
    </p>
    <p
      v-else-if="open && !ours"
      class="pb-4 pl-7.5 text-[15px] text-page-muted max-md:pl-0"
      role="status"
    >
      {{ $t('common.loading') }}
    </p>
    <ul v-else class="pb-3 pl-7.5 max-md:pl-0">
      <li
        v-for="o in shown"
        :key="o.id"
        class="flex flex-wrap items-center gap-x-4.5 gap-y-2 border-t border-page-hairline py-3"
        data-testid="security-marked-item"
      >
        <div class="min-w-0 flex-[1_1_320px]">
          <h3 class="text-16 leading-snug font-[650] text-page-text">{{ o.title }}</h3>
          <p class="text-[15px] leading-normal [overflow-wrap:anywhere] text-page-muted">
            {{ o.line }}
          </p>
        </div>
        <button
          v-if="can"
          type="button"
          class="min-h-11 rounded-full bg-page-pill px-4.5 text-14 font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-60"
          :disabled="busy"
          :aria-label="$t('security.answers.backLabel', { what: `${o.title}. ${o.line}` })"
          data-testid="security-back"
          @click="$emit('undo', [o.id])"
        >
          {{ $t('security.answers.back') }}
        </button>
      </li>
    </ul>
    <button
      v-if="!all && list.length > FIRST"
      type="button"
      class="mb-3 ml-7.5 min-h-11 rounded-full bg-page-pill px-4.5 text-14 font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text max-md:ml-0"
      @click="all = true"
    >
      {{ $t('security.answers.all', { n: list.length }) }}
    </button>
  </details>
</template>
