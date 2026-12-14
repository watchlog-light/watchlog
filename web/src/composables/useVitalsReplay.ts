// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay (1.14.0): GET /overview/all/replay, the moment shown (null: now, the live map)
// and Play. Play runs the 24 hours in PLAY_MS on requestAnimationFrame, which the browser holds
// while the tab is hidden; under prefers-reduced-motion it steps an hour at a time instead, and
// holds while the tab is hidden too. It ends at now, on the live map.
import type { AllClustersReplay } from '@watchlog/api-types';
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, type Ref } from 'vue';
import { api } from '@/api/client';
import { PLAY_MS, STEP_MS } from '@/lib/vitals-replay';

/** Under prefers-reduced-motion, an hour's step this often. */
export const STEP_EVERY_MS = 700;

export function useVitalsReplay(still: Ref<boolean>) {
  const data = shallowRef<AllClustersReplay | null>(null);
  const error = ref(false);
  const loading = ref(false);
  async function load() {
    if (loading.value) return;
    loading.value = true;
    try {
      data.value = await api<AllClustersReplay>('/overview/all/replay');
      error.value = false;
    } catch {
      error.value = true;
    } finally {
      loading.value = false;
    }
  }

  const from = computed(() => (data.value ? Date.parse(data.value.from) : 0));
  const to = computed(() => (data.value ? Date.parse(data.value.to) : 0));
  /** The moment shown; null: now, the live map. */
  const at = ref<number | null>(null);
  const playing = ref(false);
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;

  function seek(ms: number | null) {
    if (ms === null || !data.value || ms >= to.value) at.value = null;
    else at.value = Math.max(from.value, Math.round(ms));
  }
  function pause() {
    playing.value = false;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  }
  /** On by `ms`; at now it stops, on the live map. */
  function advance(ms: number): boolean {
    const next = (at.value ?? from.value) + ms;
    if (next >= to.value) {
      pause();
      at.value = null;
      return false;
    }
    at.value = next;
    return true;
  }
  function onFrame(now: number) {
    if (!playing.value) return;
    // A long gap (the tab was hidden) counts as one frame's worth, so it never jumps.
    const dt = Math.min(Math.max(0, now - last), 100);
    last = now;
    if (advance((dt * (to.value - from.value)) / PLAY_MS)) raf = requestAnimationFrame(onFrame);
  }
  function onStep() {
    if (!playing.value) return;
    if (document.visibilityState !== 'hidden' && !advance(STEP_MS)) return;
    timer = setTimeout(onStep, STEP_EVERY_MS);
  }
  function play() {
    if (!data.value || playing.value) return;
    if (at.value === null) at.value = from.value;
    playing.value = true;
    if (still.value) {
      timer = setTimeout(onStep, STEP_EVERY_MS);
    } else {
      last = performance.now();
      raf = requestAnimationFrame(onFrame);
    }
  }
  if (getCurrentScope()) onScopeDispose(pause);

  return { data, error, loading, load, from, to, at, playing, seek, play, pause };
}
