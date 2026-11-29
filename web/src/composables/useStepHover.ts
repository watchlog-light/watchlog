// SPDX-License-Identifier: AGPL-3.0-only
// The step under the pointer on an SVG chart of `n` equal steps (1.4.3): its index and where it
// sits as a share of the width, so a chart drawn by hand gets the same tooltip as the others.
import { ref } from 'vue';

export function useStepHover(n: () => number, centred = false) {
  const index = ref<number | null>(null);
  const at = ref(0);
  function move(e: PointerEvent) {
    const steps = n();
    if (steps < 1) return;
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const f = Math.min(Math.max((e.clientX - r.left) / (r.width || 1), 0), 1);
    at.value = f;
    // Points at the ends of their steps (a line through n points) or steps across (bars).
    index.value = centred
      ? Math.round(f * Math.max(steps - 1, 0))
      : Math.min(steps - 1, Math.floor(f * steps));
  }
  const leave = () => (index.value = null);
  return { index, at, move, leave };
}

/** The time at step `i` of `n` between two ISO times. */
export function stepTime(fromIso: string, toIso: string, n: number, i: number, centred = false) {
  const a = Date.parse(fromIso);
  const b = Date.parse(toIso);
  const f = centred ? i / Math.max(n - 1, 1) : i / Math.max(n, 1);
  return new Date(a + (b - a) * f);
}
