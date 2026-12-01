<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

// The section pills (1.6, ADR-255): they scroll to their section, stick under the header while
// the page scrolls and light up the section in view. They never switch the page.
const props = defineProps<{ items: { id: string; label: string }[] }>();
const active = ref(props.items[0]?.id ?? '');
const bar = ref<HTMLElement | null>(null);
let scroller: HTMLElement | Window = window;
/** The section a pill (or "See what broke") went to: it stays lit until the user scrolls. */
let wanted: string | null = null;
const release = () => (wanted = null);

function scrollParent(el: HTMLElement | null): HTMLElement | Window {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return window;
}
function spy() {
  const top = (bar.value?.getBoundingClientRect().bottom ?? 0) + 48;
  let current = props.items[0]?.id ?? '';
  for (const it of props.items) {
    const el = document.getElementById(it.id);
    if (el && el.getBoundingClientRect().top <= top) current = it.id;
  }
  // At the very end, the last section is the one in view, unless one was asked for.
  const s = scroller instanceof Window ? document.documentElement : scroller;
  if (s.scrollTop + s.clientHeight >= s.scrollHeight - 4)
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
onMounted(() => {
  scroller = scrollParent(bar.value);
  scroller.addEventListener('scroll', spy, { passive: true });
  for (const e of ['wheel', 'touchstart', 'keydown'] as const)
    scroller.addEventListener(e, release, { passive: true });
  spy();
});
onBeforeUnmount(() => {
  scroller.removeEventListener('scroll', spy);
  for (const e of ['wheel', 'touchstart', 'keydown'] as const)
    scroller.removeEventListener(e, release);
});
defineExpose({ go });
</script>

<template>
  <nav
    ref="bar"
    class="sticky top-0 z-20 -mx-10 flex items-center gap-2 bg-page-bg px-10 py-2.5 text-14 max-md:-mx-4 max-md:px-4"
    :aria-label="$t('appPage.pills.label')"
    data-testid="jump-pills"
  >
    <div class="flex min-w-0 gap-2 overflow-x-auto">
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
    <span class="ml-auto shrink-0 self-center text-13 text-page-muted max-lg:hidden">{{
      $t('appPage.pills.hint')
    }}</span>
  </nav>
</template>
