<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

// The step's region (ADR-314): a green frame with "Step n · Look here", the rest of the content
// dimmed. It never takes a click: the page under it stays usable. It follows the region as the
// page scrolls or grows, inside the content pane and above the bottom sheet on a phone.
const props = defineProps<{ el: HTMLElement; label: string; bottom: number }>();
const emit = defineEmits<{ lost: [] }>();

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}
const OUTSET = 6;
/** The label's height: the gap a page leaves between its sections, so it covers neither side. */
const LABEL = 20;
const pane = ref<Box | null>(null);
const frame = ref<Box | null>(null);
let raf = 0;

const same = (a: Box | null, b: Box) =>
  !!a && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;

function tick() {
  if (!props.el.isConnected) {
    emit('lost');
    return;
  }
  const main = document.getElementById('main');
  const m = main
    ? main.getBoundingClientRect()
    : { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
  const p = {
    top: Math.round(m.top),
    left: Math.round(m.left),
    width: Math.round(m.width),
    height: Math.max(0, Math.round(m.height - props.bottom)),
  };
  const r = props.el.getBoundingClientRect();
  const f = {
    top: Math.round(r.top - m.top - OUTSET),
    left: Math.round(r.left - m.left - OUTSET),
    width: Math.round(r.width + 2 * OUTSET),
    height: Math.round(r.height + 2 * OUTSET),
  };
  if (!same(pane.value, p)) pane.value = p;
  if (!same(frame.value, f)) frame.value = f;
  raf = requestAnimationFrame(tick);
}
onMounted(tick);
onBeforeUnmount(() => cancelAnimationFrame(raf));

/** Over the region, in the gap above it; where the pane has none, in the gap under it. */
const above = computed(() => !frame.value || frame.value.top + OUTSET >= LABEL);
const px = (b: Box) => ({
  top: `${b.top}px`,
  left: `${b.left}px`,
  width: `${b.width}px`,
  height: `${b.height}px`,
});
</script>

<template>
  <div
    v-if="pane && frame"
    class="pointer-events-none fixed z-30 overflow-hidden"
    :style="px(pane)"
    aria-hidden="true"
    data-testid="guide-frame-layer"
  >
    <div
      class="guide-frame absolute rounded-card border-2 border-primary"
      :style="px(frame)"
      data-testid="guide-frame"
    >
      <span
        class="absolute left-2 flex h-5 items-center rounded-full bg-primary px-2.5 font-mono text-11 font-bold tracking-wider whitespace-nowrap text-on-primary uppercase"
        :style="above ? { top: '-16px' } : { bottom: '-16px' }"
        data-testid="guide-frame-label"
        >{{ label }}</span
      >
    </div>
  </div>
</template>

<style>
/* The ring around the region, and the dimming of everything else in the pane around it. */
.guide-frame {
  box-shadow:
    0 0 0 6px var(--color-primary-soft),
    0 0 0 200vmax color-mix(in oklab, var(--color-bg) 55%, transparent);
}
</style>
