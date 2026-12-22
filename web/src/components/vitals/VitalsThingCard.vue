<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import AcStatusIcon from '@/components/all-clusters/AcStatusIcon.vue';
import { subjectLink, type Idle, type Subject } from '@/lib/all-clusters-board';
import { formatWhen } from '@/lib/format';
import { cachedFacts, loadFacts, thingKey, type ThingFacts } from '@/lib/vitals-facts';

// Vitals' "Healthy" card (the design's hover-click): a healthy thing the map's user clicked, with
// two or three facts from its own page's endpoint, "Open this …" and the way back to the
// problem. The same frame as the problem's card, so the map keeps its place.
const props = defineProps<{ subject: Subject; idle?: Idle }>();
const emit = defineEmits<{ back: [] }>();
const { t, te } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);

const facts = ref<ThingFacts | null>(cachedFacts(props.subject) ?? null);
watch(
  () => thingKey(props.subject),
  (key) => {
    facts.value = cachedFacts(props.subject) ?? null;
    if (facts.value) return;
    void loadFacts(props.subject, tr).then((f) => {
      // A later click wins: an answer for the previous thing is dropped.
      if (thingKey(props.subject) === key) facts.value = f;
    });
  },
  { immediate: true },
);

const kindWord = (group: 'kind' | 'kindTitle') => {
  const key = `vitals.thingCard.${group}.${props.subject.kind}`;
  return te(key) ? t(key) : props.subject.kind;
};
/** The rows: its facts, or its state and since when when it has none. */
const rows = computed(() => {
  const f = facts.value;
  if (!f) return [];
  if (f.facts.length) return f.facts;
  return [
    { label: t('vitals.facts.state'), value: f.state },
    ...(f.since ? [{ label: t('vitals.facts.since'), value: formatWhen(f.since) }] : []),
  ];
});
</script>

<template>
  <section
    class="flex w-full max-w-[440px] flex-col gap-2 rounded-[12px] border border-border bg-surface-1 px-4 py-3 shadow-lg"
    :aria-label="$t('vitals.thingCard.label')"
    data-testid="vitals-thing-card"
  >
    <div class="flex min-w-0 items-center gap-2 text-13 whitespace-nowrap">
      <span
        class="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-text"
        data-testid="vitals-thing-chip"
      >
        <AcStatusIcon status="healthy" :idle="!!idle" />
        <span class="font-semibold">{{ $t(`allClusters.status.${idle ?? 'healthy'}`) }}</span>
      </span>
      <span
        class="min-w-0 truncate text-text-muted"
        :title="subject.cluster.name"
        data-testid="vitals-thing-where"
        >{{
          $t('vitals.thingCard.where', {
            kind: kindWord('kindTitle'),
            cluster: subject.cluster.name,
          })
        }}</span
      >
      <button
        type="button"
        class="ml-auto shrink-0 text-13 text-link hover:text-primary-hover hover:underline max-lg:min-h-11"
        data-testid="vitals-thing-back"
        @click="emit('back')"
      >
        {{ $t('vitals.thingCard.back') }}
      </button>
    </div>
    <p
      class="truncate font-mono text-20 leading-snug font-semibold text-text"
      :title="subject.name"
      data-testid="vitals-thing-name"
    >
      {{ subject.name }}
    </p>
    <!-- Under 820 px of screen height a third row gives way, so the map and the card fit. -->
    <dl v-if="facts" class="flex flex-col text-13" data-testid="vitals-thing-facts">
      <div
        v-for="(f, i) in rows"
        :key="i"
        :class="[
          'flex min-w-0 items-baseline justify-between gap-4 border-t border-border py-1',
          i > 1 && '[@media(max-height:819px)]:hidden',
        ]"
        data-testid="vitals-thing-fact"
      >
        <dt class="shrink-0 text-text-muted">{{ f.label }}</dt>
        <dd class="min-w-0 truncate text-right font-mono text-text" :title="f.value">
          {{ f.value }}
        </dd>
      </div>
    </dl>
    <div
      v-else
      class="flex flex-col"
      role="status"
      :aria-label="$t('vitals.thingCard.loading')"
      data-testid="vitals-thing-loading"
    >
      <div
        v-for="i in 3"
        :key="i"
        :class="[
          'flex items-center justify-between border-t border-border py-2',
          i > 2 && '[@media(max-height:819px)]:hidden',
        ]"
      >
        <span class="h-3 w-20 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
        <span class="h-3 w-28 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
      </div>
    </div>
    <div class="flex flex-wrap gap-2">
      <RouterLink
        :to="subjectLink(subject)"
        class="inline-flex min-h-9 items-center rounded-control bg-text px-4 text-14 font-semibold text-bg hover:opacity-90 max-lg:min-h-11"
        data-testid="vitals-thing-open"
      >
        {{ $t('vitals.thingCard.open', { kind: kindWord('kind') }) }}
      </RouterLink>
    </div>
  </section>
</template>
