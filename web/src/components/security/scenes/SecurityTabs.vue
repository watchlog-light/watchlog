<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { nextTick, onMounted, ref, watch, type Component } from 'vue';
import type { CardSize, SceneShape } from '@/composables/useCardSize';
import type { Mood } from '@/lib/security';
import type { Tab } from '@/lib/securityScenes';

// The tab bar of the Security card (SPEC §4.20, ADR-360): an icon in its state's colour, the
// name, and the most serious thing in one short line. All eight stand side by side from 720 px of
// card up; below that they are one row to swipe, with the open one in view and the cut edge faded.
export interface TabItem {
  tab: Tab;
  name: string;
  /** The short line on it. */
  short: string;
  /** Everything of it, for a screen reader. */
  say: string;
  mood: Mood;
  icon: Component;
}
const props = defineProps<{ tabs: TabItem[]; open: Tab; size: CardSize; shape: SceneShape }>();
const emit = defineEmits<{ pick: [tab: Tab] }>();

const bar = ref<HTMLElement | null>(null);
/** Which edges hide a part of the row. */
const cut = ref('');
function edges() {
  const el = bar.value;
  if (!el) return;
  const left = el.scrollLeft > 2;
  const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  cut.value = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
}
/** Brings the open tab into the middle of the row; nothing else on the page moves. */
async function centre() {
  await nextTick();
  const el = bar.value;
  const on = el?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!el || !on) return;
  const box = el.getBoundingClientRect();
  const its = on.getBoundingClientRect();
  el.scrollLeft += its.left - box.left - (box.width - its.width) / 2;
  edges();
}
onMounted(centre);
watch(() => [props.open, props.size, props.shape, props.tabs.length], centre);

function onKey(e: KeyboardEvent, i: number) {
  const n = props.tabs.length;
  const to = {
    ArrowRight: (i + 1) % n,
    ArrowLeft: (i - 1 + n) % n,
    Home: 0,
    End: n - 1,
  }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  emit('pick', props.tabs[to]!.tab);
  void nextTick(() =>
    bar.value?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus({ preventScroll: true }),
  );
}
/** The visible words are always part of the accessible name. */
const label = (x: TabItem) =>
  x.say === x.short ? `${x.name}, ${x.short}` : `${x.name}, ${x.short}. ${x.say}`;
</script>

<template>
  <div
    ref="bar"
    class="tabs"
    role="tablist"
    :aria-label="$t('security.scene.tabs')"
    :data-size="size"
    :data-shape="shape"
    :data-cut="cut || undefined"
    data-testid="security-tabs"
    @scroll.passive="edges"
  >
    <button
      v-for="(x, i) in tabs"
      :id="`sec-tab-${x.tab}`"
      :key="x.tab"
      type="button"
      role="tab"
      class="tab"
      :aria-selected="open === x.tab ? 'true' : 'false'"
      :aria-label="label(x)"
      aria-controls="sec-panel"
      :tabindex="open === x.tab ? 0 : -1"
      :data-tab="x.tab"
      :data-mood="x.mood"
      data-testid="security-tab"
      @click="emit('pick', x.tab)"
      @keydown="onKey($event, i)"
    >
      <component :is="x.icon" class="icon" :stroke-width="1.9" aria-hidden="true" />
      <span class="words">
        <b class="name">{{ x.name }}</b>
        <span class="say" data-testid="security-tab-say">{{ x.short }}</span>
      </span>
      <span class="bar" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.tabs {
  display: flex;
  gap: 4px;
  padding: 0 20px;
  border-bottom: 1px solid var(--page-hairline);
  overflow-x: auto;
  scrollbar-width: none;
}
.tabs::-webkit-scrollbar {
  display: none;
}
.tabs[data-cut] {
  --from: var(--page-text);
  --to: var(--page-text);
  /* What is cut fades out; the hairline under the tabs doesn't. */
  mask:
    linear-gradient(var(--page-text), var(--page-text)) bottom / 100% 1px no-repeat,
    linear-gradient(to right, var(--from), var(--page-text) 36px calc(100% - 36px), var(--to));
}
.tabs[data-cut='left'],
.tabs[data-cut='both'] {
  --from: transparent;
}
.tabs[data-cut='right'],
.tabs[data-cut='both'] {
  --to: transparent;
}
.tab {
  position: relative;
  display: flex;
  flex: 1 0 auto;
  align-items: center;
  gap: 10px;
  min-height: 68px;
  padding: 0 11px;
  border-radius: 16px 16px 0 0;
  color: var(--page-text);
  text-align: left;
  transition: background 0.2s;
  --ink: var(--page-muted);
  --line: var(--page-neutral);
}
.tab[data-mood='bad'] {
  --ink: var(--page-red-text);
  --line: var(--page-red);
}
.tab[data-mood='warn'] {
  --ink: var(--page-amber-text);
  --line: var(--page-amber);
}
.tab[data-mood='ok'] {
  --ink: var(--page-green-text);
  --line: var(--page-green);
}
.tab[aria-selected='true'] {
  background: var(--page-raised);
}
/* Not on a touch screen: there it would stay after the press. */
@media (hover: hover) {
  .tab:hover {
    background: var(--page-raised);
  }
}
.tab:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: -3px;
}
.icon {
  flex: none;
  width: 23px;
  height: 23px;
  color: var(--ink);
}
.name {
  display: block;
  font-size: 14.5px;
  line-height: 1.3;
  font-weight: 620;
  white-space: nowrap;
}
.tab[aria-selected='true'] .name {
  font-weight: 700;
}
.say {
  font-size: 13px;
  line-height: 1.3;
  font-weight: 550;
  color: var(--ink);
  white-space: nowrap;
}
.bar {
  position: absolute;
  right: 11px;
  bottom: 0;
  left: 11px;
  height: 3px;
  border-radius: 3px 3px 0 0;
}
.tab[aria-selected='true'] .bar {
  background: var(--line);
}
.tabs[data-size='middle'] {
  gap: 2px;
  padding: 0 14px;
}
.tabs[data-size='middle'] .tab {
  flex-direction: column;
  align-items: flex-start;
  gap: 7px;
  padding: 12px 10px 14px;
}
.tabs[data-size='middle'] .name {
  font-size: 13.5px;
}
.tabs[data-size='middle'] .icon {
  width: 21px;
  height: 21px;
}
/* All eight fit from 720 px up, whatever they say. */
.tabs[data-shape='mid'] {
  gap: 0;
  padding: 0 6px;
}
.tabs[data-shape='mid'] .tab {
  padding: 12px 4px 14px;
}
.tabs[data-shape='mid'] .bar {
  right: 4px;
  left: 4px;
}
.tabs[data-size='narrow'] {
  padding: 0 8px;
}
@media (prefers-reduced-motion: reduce) {
  .tab {
    transition: none;
  }
}
</style>
