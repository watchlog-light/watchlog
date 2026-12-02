<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

// The section pills (1.6, ADR-252; 1.6.1): a full-width, opaque strip of the content column
// that sticks flush under what is above the content (the top bar, and a banner when there is
// one): its offset is measured from the scroll container, never written down. A hairline under
// it only while it is stuck. A pill scrolls its section's title to just under the strip (the
// strip's height is the sections' scroll margin), the pill of the section in view lights up,
// and on a phone the pills scroll sideways with the lit one kept in view. While a period is
// chosen on the chart, the strip says it and offers Reset, from anywhere on the page.
const props = defineProps<{ items: { id: string; label: string }[]; zoomText?: string | null }>();
const emit = defineEmits<{ reset: [] }>();
const active = ref(props.items[0]?.id ?? '');
const bar = ref<HTMLElement | null>(null);
const strip = ref<HTMLElement | null>(null);
const stuck = ref(false);
const top = ref(0);
let scroller: HTMLElement | null = null;
let ro: ResizeObserver | null = null;
/** The section a pill (or "See what broke") went to: it stays lit until the user scrolls. */
let wanted: string | null = null;
const release = () => (wanted = null);

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return null;
}
/** Flush with the scroll container's top edge: its padding, measured. */
function measure() {
  if (!scroller || !bar.value) return;
  top.value = -parseFloat(getComputedStyle(scroller).paddingTop || '0');
  const page =
    bar.value.closest<HTMLElement>('[data-testid="nginx-page"]') ?? bar.value.parentElement;
  page?.style.setProperty('--app-bar-h', `${Math.round(bar.value.offsetHeight)}px`);
}
function spy() {
  if (!bar.value) return;
  const b = bar.value.getBoundingClientRect();
  const edge = scroller ? scroller.getBoundingClientRect().top : 0;
  stuck.value = b.top <= edge + 0.5 && (scroller?.scrollTop ?? 0) > 0;
  // The section that fills most of what is visible under the strip (ties: the earlier one).
  const viewBottom = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
  let current = props.items[0]?.id ?? '';
  let most = -1;
  for (const it of props.items) {
    const el = document.getElementById(it.id);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    const seen = Math.min(r.bottom, viewBottom) - Math.max(r.top, b.bottom);
    if (seen > most + 1) {
      most = seen;
      current = it.id;
    }
  }
  // Nothing scrolled (or nothing to scroll): the first section is the one in view.
  const s = scroller ?? document.documentElement;
  if (s.scrollTop <= 0) current = props.items[0]?.id ?? current;
  else if (s.scrollTop + s.clientHeight >= s.scrollHeight - 4)
    current = props.items.at(-1)?.id ?? current;
  active.value = wanted ?? current;
}
function go(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  wanted = props.items.some((i) => i.id === id)
    ? id
    : (props.items.find((i) => el.contains(document.getElementById(i.id)))?.id ?? null);
  el.scrollIntoView({
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start',
  });
  active.value = wanted ?? id;
  // The section's heading takes the focus, so the keyboard continues from there.
  const h = el.querySelector<HTMLElement>('h2') ?? el;
  h.setAttribute('tabindex', '-1');
  h.focus({ preventScroll: true });
}
// The lit pill stays in view in the strip (sideways on a phone), without moving the page.
watch(active, async (id) => {
  await nextTick();
  const s = strip.value;
  const pill = s?.querySelector<HTMLElement>(`[data-target="${id}"]`);
  if (!s || !pill) return;
  const l = pill.offsetLeft - s.offsetLeft;
  if (l < s.scrollLeft) s.scrollLeft = l - 8;
  else if (l + pill.offsetWidth > s.scrollLeft + s.clientWidth)
    s.scrollLeft = l + pill.offsetWidth - s.clientWidth + 8;
});
onMounted(() => {
  scroller = scrollParent(bar.value);
  const target: HTMLElement | Window = scroller ?? window;
  target.addEventListener('scroll', spy, { passive: true });
  for (const e of ['wheel', 'touchstart', 'keydown'] as const)
    target.addEventListener(e, release, { passive: true });
  ro = new ResizeObserver(() => {
    measure();
    spy();
  });
  if (scroller) ro.observe(scroller);
  if (bar.value) ro.observe(bar.value);
  measure();
  spy();
});
onBeforeUnmount(() => {
  const target: HTMLElement | Window = scroller ?? window;
  target.removeEventListener('scroll', spy);
  for (const e of ['wheel', 'touchstart', 'keydown'] as const)
    target.removeEventListener(e, release);
  ro?.disconnect();
});
defineExpose({ go });
</script>

<template>
  <nav
    ref="bar"
    :class="[
      'sticky z-30 -mx-10 flex items-center gap-3 bg-page-bg px-10 py-[11px] text-14 max-md:-mx-4 max-md:px-4',
      stuck ? 'shadow-[0_1px_0_var(--page-hairline)]' : '',
    ]"
    :style="{ top: `${top}px` }"
    :aria-label="$t('appPage.pills.label')"
    data-testid="jump-pills"
    :data-stuck="stuck ? 'true' : 'false'"
  >
    <div ref="strip" class="flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]">
      <a
        v-for="it in items"
        :key="it.id"
        :href="`#${it.id}`"
        :aria-current="active === it.id ? 'true' : undefined"
        :class="[
          'inline-flex shrink-0 items-center rounded-full px-4 py-2 whitespace-nowrap max-lg:min-h-11',
          active === it.id
            ? 'bg-page-cta font-semibold text-page-on-cta'
            : 'bg-page-panel text-page-muted shadow-page-panel hover:text-page-text',
        ]"
        data-testid="jump-pill"
        :data-target="it.id"
        @click.prevent="go(it.id)"
        >{{ it.label }}</a
      >
    </div>
    <span v-if="zoomText" class="flex shrink-0 items-center gap-2.5" data-testid="zoom-bar">
      <span class="text-13 text-page-muted tabular-nums max-md:hidden">{{ zoomText }}</span>
      <button
        type="button"
        class="inline-flex items-center rounded-full bg-page-secondary px-3.5 py-1.5 text-13 font-semibold text-page-text hover:bg-page-secondary-hover max-lg:min-h-11"
        data-testid="zoom-reset"
        @click="emit('reset')"
      >
        {{ $t('appPage.chart.reset') }}
      </button>
    </span>
  </nav>
</template>
