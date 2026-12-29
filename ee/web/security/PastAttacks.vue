<!-- SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise -->
<script setup lang="ts">
import type { SecurityPast } from '@watchlog/api-types';
import {
  pastTitle,
  storyOf,
  type AttackItem,
  type SecuritySide,
  type StoryContext,
} from '@watchlog/security-words';
import { computed, ref, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import ErrorState from '@/components/ui/ErrorState.vue';
import { clock, dayWords } from '@/lib/problem-words';
import type { Speaker } from '@/lib/security';
import { lastedOf } from './replay';

// Past attacks (ADR-358): what was over in the last 30 days, each with how it began and how it
// ended. Told by the same words as an attack that is on; names in them are text.
const props = defineProps<{
  cluster: { id: string; name: string };
  side: SecuritySide;
  count: number;
  s: Speaker;
  now: number;
}>();
const { t } = useI18n();
const id = useId();
const past = shallowRef<SecurityPast | null>(null);
const failed = ref(false);
const loading = ref(false);
const open = ref<string | null>(null);

async function load() {
  const cluster = props.cluster.id;
  loading.value = true;
  try {
    const got = await api<SecurityPast>(`/security/past?cluster=${encodeURIComponent(cluster)}`);
    if (props.cluster.id !== cluster) return;
    past.value = got;
    failed.value = false;
  } catch {
    if (props.cluster.id === cluster) failed.value = true;
  } finally {
    if (props.cluster.id === cluster) loading.value = false;
  }
}
watch(
  () => [props.cluster.id, props.count] as const,
  ([cluster], before) => {
    if (before && before[0] !== cluster) {
      past.value = null;
      failed.value = false;
    }
    void load();
  },
  { immediate: true },
);

/** "6 minutes", "3 hours", "2 days". */
function span(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 90) return t('securityPro.past.minutes', { n: min }, min);
  const hours = Math.round(min / 60);
  if (hours < 48) return t('securityPro.past.hours', { n: hours }, hours);
  const days = Math.round(hours / 24);
  return t('securityPro.past.days', { n: days }, days);
}
const CARD = {
  bad: { box: 'bg-page-marker-red', ink: 'text-page-red-text' },
  told: { box: 'bg-page-pill', ink: 'text-page-muted' },
  good: { box: 'bg-sec-green-node', ink: 'text-page-green-text' },
};
const attacks = computed(() =>
  (past.value?.attacks ?? []).map((a) => {
    const items = a.items as AttackItem[];
    const ctx: StoryContext = {
      side: props.side,
      name: props.cluster.name,
      marks: a.marks,
      told: a.openedAt,
      ended: a.endedAt,
    };
    const story = storyOf(items, ctx);
    const ms = lastedOf(a.beganAt, items);
    const date = dayWords(a.beganAt, props.now);
    const day = (iso: string) => new Date(iso).toDateString();
    return {
      id: a.id,
      title: props.s.say(pastTitle(items, ctx)),
      line:
        ms === null
          ? t('securityPro.past.date', { date })
          : t('securityPro.past.line', { date, time: span(ms) }),
      moments: story.moments.map((m) => ({
        // Hours are enough on its first day.
        at:
          day(m.at) === day(story.began)
            ? clock(m.at)
            : `${dayWords(m.at, props.now)}, ${clock(m.at)}`,
        text: props.s.say(m.text),
        ...CARD[m.tone],
      })),
    };
  }),
);
</script>

<template>
  <section class="mt-10" :aria-labelledby="id" data-testid="security-past">
    <h2 :id="id" class="text-26 leading-tight font-[730] tracking-[-0.03em]">
      {{ $t('securityPro.past.title') }}
    </h2>
    <ErrorState
      v-if="failed"
      inline
      class="mt-3.5"
      :message="$t('securityPro.past.error')"
      :retrying="loading"
      @retry="load"
    />
    <div
      v-if="attacks.length"
      class="mt-3.5 rounded-[24px] bg-page-panel px-7 py-1.5 shadow-page-panel max-md:px-4.5"
    >
      <article
        v-for="a in attacks"
        :key="a.id"
        class="border-t border-page-hairline py-4 first:border-t-0"
        data-testid="past-attack"
      >
        <div class="flex flex-wrap items-center gap-x-4.5 gap-y-2.5">
          <div class="min-w-0 flex-[1_1_320px]">
            <h3
              class="text-[18px] leading-snug font-[680] tracking-[-0.015em] [overflow-wrap:anywhere] text-page-text"
            >
              {{ a.title }}
            </h3>
            <p class="text-16 leading-normal text-page-muted">{{ a.line }}</p>
          </div>
          <button
            type="button"
            class="min-h-11.5 rounded-full bg-page-pill px-5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            :aria-expanded="open === a.id ? 'true' : 'false'"
            :aria-controls="`${id}-${a.id}`"
            data-testid="past-open"
            @click="open = open === a.id ? null : a.id"
          >
            {{ $t(open === a.id ? 'securityPro.past.close' : 'securityPro.past.open') }}
          </button>
        </div>
        <ol
          v-if="open === a.id"
          :id="`${id}-${a.id}`"
          class="drop mt-3 mb-1 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-2.5"
        >
          <li
            v-for="(m, i) in a.moments"
            :key="i"
            :class="['rounded-[16px] px-4 py-3.5', m.box]"
            data-testid="past-moment"
          >
            <span :class="['block text-14 font-[650] tabular-nums', m.ink]">{{ m.at }}</span>
            <span class="text-16 leading-snug [overflow-wrap:anywhere] text-page-text">{{
              m.text
            }}</span>
          </li>
        </ol>
      </article>
    </div>
    <p v-if="past" class="mt-2.5 px-1 text-14 text-page-muted">
      {{ $t('securityPro.past.older', { n: past.days }) }}
    </p>
  </section>
</template>

<style scoped>
.drop {
  animation: enter 0.25s ease-out;
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drop {
    animation: none;
  }
}
</style>
