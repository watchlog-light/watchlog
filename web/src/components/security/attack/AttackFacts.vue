<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  circleFacts,
  type AttackItem,
  type Story,
  type StoryCircle,
  type StoryContext,
} from '@watchlog/security-words';
import { ChevronLeft } from '@lucide/vue';
import { computed } from 'vue';
import type { Speaker } from '@/lib/security';

// What is known of the circle that was pressed: what it is, its facts one to a line, and the way
// to the step that ends it. The names in it are whatever somebody chose: text, never a link.
const props = defineProps<{
  circle: StoryCircle;
  story: Story;
  items: AttackItem[];
  ctx: StoryContext;
  s: Speaker;
}>();
const emit = defineEmits<{ back: []; step: [id: string] }>();
const facts = computed(() => circleFacts(props.circle, props.story, props.items, props.ctx));
/** The step that ends it: its own, or that of what it is tied to, or of the same finding. */
const step = computed(() => {
  const steps = props.story.steps.filter((x) => !x.done);
  const items = new Set(props.circle.items);
  const tied = props.story.lines.flatMap((l) =>
    l.to === props.circle.id ? [l.from] : l.from === props.circle.id ? [l.to] : [],
  );
  const own = steps.find((x) => props.circle.steps.includes(x.id));
  const same = steps.find((x) => x.items.some((i) => items.has(i)));
  const near = steps.find((x) => x.circle && tied.includes(x.circle));
  // Outside there is nothing to do: the stranger is stopped at the door they use.
  return own ?? (props.circle.side === 'inside' ? (same ?? near) : (near ?? same)) ?? null;
});
</script>

<template>
  <div data-testid="attack-facts">
    <button
      type="button"
      class="-mt-2 mb-1 inline-flex min-h-11 items-center gap-1.5 rounded-[10px] pr-2 text-[15px] font-semibold text-page-muted hover:text-page-text focus-visible:outline-3 focus-visible:outline-page-text"
      data-testid="attack-back"
      @click="emit('back')"
    >
      <ChevronLeft class="size-4.5" aria-hidden="true" />{{ $t('security.attack.steps.title') }}
    </button>
    <h3
      class="text-[23px] leading-tight font-[720] tracking-[-0.025em] [overflow-wrap:anywhere] text-page-text"
    >
      {{ s.say(circle.title) }}
    </h3>
    <p
      v-if="facts.text.length"
      class="mt-2 text-16 leading-normal text-pretty [overflow-wrap:anywhere] text-page-body"
    >
      {{ s.line(facts.text) }}
    </p>
    <dl class="mt-3.5">
      <div
        v-for="r in facts.rows"
        :key="r.name.key"
        class="flex justify-between gap-4 border-t border-page-hairline py-2.5 text-[15px]"
        data-testid="attack-fact"
      >
        <dt class="flex-none text-page-muted">{{ s.say(r.name) }}</dt>
        <dd
          class="min-w-0 text-right font-[620] [overflow-wrap:anywhere] text-page-text tabular-nums"
        >
          {{ s.say(r.value) }}
        </dd>
      </div>
    </dl>
    <button
      v-if="step"
      type="button"
      class="mt-3.5 min-h-12 w-full rounded-full bg-page-cta px-5 text-[15px] font-[650] text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
      data-testid="attack-how"
      @click="emit('step', step.id)"
    >
      {{ $t('security.attack.facts.how') }}
    </button>
  </div>
</template>
