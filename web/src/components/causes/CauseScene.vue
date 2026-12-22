<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import type { SceneView } from '@/lib/cause-scene';
import { say, type Line } from '@/lib/causes';
import { formatWhen } from '@/lib/format';
import SceneLock from './SceneLock.vue';
import SceneQueue from './SceneQueue.vue';

// The alert page's scene (ADR-328): one drawing per cause that has one, chosen by its kind,
// with the names, facts and links under it as text (the drawing itself is hidden from screen
// readers: it says nothing the text doesn't). Wide, the three texts sit under their shapes;
// on a phone the drawing stands upright with the texts as a list. It moves only while the
// alert fires with this cause, pauses off screen, and is still when less motion is asked for.
const props = defineProps<{ view: SceneView; live: boolean }>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const text = (l: string | Line) => (typeof l === 'string' ? l : say(tr, l));
const drawing = computed(() => (props.view.kind === 'row_lock' ? SceneLock : SceneQueue));

const root = ref<HTMLElement | null>(null);
const seen = ref(true);
let observer: IntersectionObserver | undefined;
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !root.value) return;
  observer = new IntersectionObserver((e) => (seen.value = e.some((x) => x.isIntersecting)));
  observer.observe(root.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div
    ref="root"
    class="rounded-card bg-bg px-4 pt-6 pb-5 @2xl:px-6"
    :class="[live ? 'scene-live' : '', live && !seen ? 'scene-paused' : '']"
    :data-live="live ? 'true' : 'false'"
    :data-scene="view.kind"
    data-testid="cause-scene"
  >
    <component :is="drawing" :view="view" class="hidden @2xl:block" />
    <component :is="drawing" :view="view" upright class="mx-auto max-w-80 @2xl:hidden" />

    <ol
      :class="[
        'mt-5 flex flex-col @2xl:mt-3 @2xl:grid @2xl:gap-x-4',
        view.captions.length === 3
          ? '@2xl:grid-cols-[20.2%_minmax(0,1fr)_20.2%]'
          : '@2xl:ml-[20.2%] @2xl:grid-cols-[minmax(0,1fr)_25.4%]',
      ]"
      :aria-label="$t('causes.panel.chain')"
      data-testid="scene-captions"
    >
      <li
        v-for="c in view.captions"
        :key="c.id"
        class="flex min-w-0 flex-col gap-1 border-t border-border py-3 text-14 leading-snug text-text-muted first:border-t-0 @2xl:items-center @2xl:border-t-0 @2xl:py-0 @2xl:text-center"
        :data-caption="c.id"
      >
        <span
          :class="[
            'max-w-full text-14 font-semibold break-words text-text',
            typeof c.name === 'string' ? 'font-mono' : '',
          ]"
          >{{ text(c.name) }}</span
        >
        <span v-for="(l, i) in c.lines" :key="i" class="max-w-full break-words">{{ text(l) }}</span>
        <span v-if="c.at" class="font-mono text-12 tabular">{{
          $t(c.at.key, { time: formatWhen(c.at.iso) })
        }}</span>
        <span
          v-if="c.id === 'root'"
          class="mt-0.5 w-fit rounded-full bg-cause-soft px-2.5 py-0.5 text-12 font-semibold text-text"
          data-testid="scene-root"
          >{{ $t('causes.panel.root') }}</span
        >
        <RouterLink
          v-if="c.open"
          :to="c.open.to"
          class="inline-flex w-fit items-center gap-1 text-13 hover:text-text hover:underline max-lg:min-h-11"
          >{{ $t(c.open.key) }}<ArrowRight class="size-3.5" aria-hidden="true"
        /></RouterLink>
      </li>
    </ol>
  </div>
</template>

<!-- Transform and opacity only. Nothing that moves crosses a shape or a text: the envelopes
     travel between two shapes, a new one appears in its own place, a halo ends short of the text. -->
<style>
.scene-halo,
.scene-send {
  opacity: 0;
}
.scene-halo,
.scene-new {
  transform-box: fill-box;
  transform-origin: center;
}
@media (prefers-reduced-motion: no-preference) {
  .scene-live .scene-halo {
    animation: scene-halo 2.6s ease-out infinite;
  }
  .scene-live .scene-send {
    animation: scene-send 2.5s linear infinite;
  }
  .scene-live .scene-new {
    animation: scene-new 2.5s ease-out infinite;
  }
  .scene-paused * {
    animation-play-state: paused !important;
  }
}
@keyframes scene-halo {
  0% {
    transform: scale(1);
    opacity: 0.75;
  }
  100% {
    transform: scale(1.35);
    opacity: 0;
  }
}
@keyframes scene-send {
  0% {
    transform: translate(0, 0);
    opacity: 0;
  }
  12%,
  85% {
    opacity: 1;
  }
  100% {
    transform: translate(var(--scene-dx, 0), var(--scene-dy, 0));
    opacity: 0;
  }
}
@keyframes scene-new {
  0%,
  60% {
    transform: scale(0.6);
    opacity: 0.15;
  }
  75%,
  100% {
    transform: none;
    opacity: 1;
  }
}
</style>
