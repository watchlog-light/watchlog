<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Gone } from '@watchlog/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink, type RouteLocationRaw } from 'vue-router';
import { api } from '@/api/client';
import ErrorState from '@/components/ui/ErrorState.vue';
import { useCardSize } from '@/composables/useCardSize';
import { useLoader } from '@/composables/useLoader';
import { ICONS } from '@/lib/egressMap';
import { gonePath, goneWhat, goneWords, nothingKept, type GoneAsk } from '@/lib/gone';

// The page of something that is gone (ADR-367): when it ran, from what image, what it tried to
// reach, how it ended and how many more like it ran that day. What isn't known isn't here; when
// nothing is, one sentence and the way back.
const props = defineProps<{
  clusterId: string;
  ask: GoneAsk;
  /** The way back of this page, for who didn't come from the Egress page. */
  back: { label: string; to: RouteLocationRaw };
}>();

/** Nothing is kept of it: a page that has something better to show then can. */
const emit = defineEmits<{ nothing: [] }>();

const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const { width } = useCardSize(root);
const narrow = computed(() => width.value > 0 && width.value < 720);

// Who came from the map goes back to it as it was.
const before = (window.history.state as { back?: unknown } | null)?.back;
const fromMap = typeof before === 'string' && /^\/egress(?:[?#]|$)/.test(before) ? before : null;
const way = computed(() =>
  fromMap ? { label: t('nav.egress'), to: fromMap as RouteLocationRaw } : props.back,
);

const page = useLoader(async () =>
  api<Gone>(gonePath(props.clusterId, props.ask)).catch((err: { status?: number }) => {
    if (err?.status === 404) return null;
    throw err;
  }),
);
watch(() => [props.clusterId, JSON.stringify(props.ask)], page.load, { immediate: true });

watch(
  () => page.loaded.value && page.data.value === null,
  (none) => none && emit('nothing'),
);

const words = computed(() =>
  page.data.value
    ? goneWords(page.data.value, props.ask, {
        t: t as never,
        now: Date.now(),
        range: '24h',
        side: 'host' in props.ask ? 'servers' : 'kubernetes',
        machines: 0,
      })
    : null,
);
const title = computed(
  () => words.value?.title ?? t('gone.title', { what: goneWhat(props.ask, t as never) }),
);
</script>

<template>
  <div
    ref="root"
    class="gone text-page-text"
    :data-size="narrow ? 'narrow' : 'wide'"
    data-testid="gone"
  >
    <RouterLink :to="way.to" class="back" data-testid="gone-back">
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
      {{ way.label }}
    </RouterLink>
    <ErrorState
      v-if="page.error.value"
      :message="$t('gone.error')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <section
      v-else
      class="card"
      :aria-label="title"
      :aria-busy="page.pending.value || undefined"
      data-testid="gone-card"
    >
      <div class="top">
        <span class="tile" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26"><path :d="ICONS.clock" /></svg>
        </span>
        <div v-if="page.loaded.value" class="its">
          <h2 class="title" data-testid="gone-title">{{ title }}</h2>
          <p class="line" data-testid="gone-line">
            {{ words?.line ?? nothingKept(ask, t as never) }}
          </p>
        </div>
        <div v-else :class="['its ghost', { on: page.skeleton.value }]">
          <p class="title">{{ title }}</p>
        </div>
      </div>
      <dl v-if="words?.cards.length" class="facts" :data-n="words.cards.length">
        <div v-for="c in words.cards" :key="c.id" class="fact" :data-testid="`gone-${c.id}`">
          <dt>{{ c.label }}</dt>
          <dd class="value">{{ c.value }}</dd>
          <dd v-if="c.sub" class="sub">{{ c.sub }}</dd>
        </div>
      </dl>
      <div v-if="words && (words.more || words.map)" class="more">
        <p v-if="words.more" data-testid="gone-more">{{ words.more }}</p>
        <RouterLink
          v-if="words.map"
          class="pill"
          :to="{
            name: 'egress',
            query: {
              cluster: clusterId,
              range: words.map.range === '24h' ? undefined : words.map.range,
              pick: 'app:one-off',
            },
          }"
          data-testid="gone-map"
          >{{ words.map.label }}</RouterLink
        >
      </div>
    </section>
  </div>
</template>

<style scoped>
.gone {
  width: 100%;
  max-width: 1192px;
  margin: 0 auto;
  font-size: 14px;
  line-height: 1.5;
}
svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.back {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  margin-bottom: 8px;
  font-weight: 600;
  color: var(--page-muted);
}
.back:hover {
  color: var(--page-text);
}
.card {
  padding: 30px 32px 32px;
  border-radius: 28px;
  background: var(--page-panel);
  box-shadow: var(--page-panel-shadow);
}
.top {
  display: flex;
  align-items: flex-start;
  gap: 20px;
}
.tile {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 16px;
  background: var(--page-pill);
  color: var(--page-muted);
}
.its {
  min-width: 0;
}
.title {
  font-size: 34px;
  line-height: 1.12;
  font-weight: 750;
  letter-spacing: -0.035em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.line {
  margin-top: 8px;
  font-size: 17px;
  color: var(--page-muted);
  overflow-wrap: anywhere;
}
.ghost {
  border-radius: 10px;
  color: transparent;
}
.ghost.on {
  background: var(--page-raised);
}
.facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  margin-top: 28px;
}
.facts[data-n='2'] {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.facts[data-n='1'] {
  grid-template-columns: minmax(0, 1fr);
}
.fact {
  min-width: 0;
  padding: 20px;
  border-radius: 20px;
  background: var(--page-raised);
}
.fact dt {
  color: var(--page-muted);
}
.value {
  margin-top: 6px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}
.sub {
  margin-top: 4px;
  color: var(--page-body);
  overflow-wrap: anywhere;
}
.more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px 24px;
  margin-top: 22px;
}
.more p {
  flex: 1 1 320px;
  font-size: 16px;
  color: var(--page-body);
}
.pill {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 0 20px;
  border-radius: 999px;
  background: var(--page-cta);
  font-size: 15px;
  font-weight: 650;
  color: var(--page-on-cta);
}
.pill:hover {
  opacity: 0.9;
}
a:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
[data-size='narrow'] .back {
  min-height: 44px;
}
[data-size='narrow'] .card {
  padding: 20px 18px 22px;
}
[data-size='narrow'] .title {
  font-size: 27px;
}
[data-size='narrow'] .facts {
  grid-template-columns: minmax(0, 1fr);
}
</style>
