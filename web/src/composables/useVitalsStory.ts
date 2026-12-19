// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310): GET /overview/all/replay?problem=,
// the step shown, Play (a step every 2.6 s, stopping on the last), ← and → and the timeline's
// marks, and the keys: Space plays or pauses, ← and → step, Esc ends it. The page freezes the
// map while a story is shown; this only says which step it is on.
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { api, ApiError } from '@/api/client';
import { STEP_MS, type VitalsStory } from '@/lib/vitals-story';

export function useVitalsStory() {
  const story = shallowRef<VitalsStory | null>(null);
  /** The problem id the story is for (`<cluster>:alert:<alert>`). */
  const id = ref<string | null>(null);
  const step = ref(0);
  const playing = ref(false);
  const loading = ref<string | null>(null);
  const error = ref<'gone' | 'failed' | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let asked = 0;

  function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    playing.value = false;
  }
  function tick() {
    const s = story.value;
    if (!s || step.value >= s.steps.length - 1) return stop();
    step.value++;
    if (step.value >= s.steps.length - 1) return stop();
    timer = setTimeout(tick, STEP_MS);
  }
  function play() {
    const s = story.value;
    if (!s) return;
    if (timer) clearTimeout(timer);
    if (step.value >= s.steps.length - 1) step.value = 0;
    playing.value = true;
    timer = setTimeout(tick, STEP_MS);
  }
  const toggle = () => (playing.value ? stop() : play());
  function go(i: number) {
    const s = story.value;
    if (!s) return;
    stop();
    step.value = Math.min(s.steps.length - 1, Math.max(0, i));
  }
  const next = () => go(step.value + 1);
  const prev = () => go(step.value - 1);

  /** Asks for a problem's story and opens it on its first step, paused. */
  async function open(problem: string): Promise<boolean> {
    const n = ++asked;
    loading.value = problem;
    error.value = null;
    try {
      const s = await api<VitalsStory>(
        `/overview/all/replay?problem=${encodeURIComponent(problem)}`,
      );
      if (n !== asked) return false;
      stop();
      story.value = s;
      id.value = problem;
      step.value = 0;
      return true;
    } catch (e) {
      if (n === asked) error.value = e instanceof ApiError && e.status === 404 ? 'gone' : 'failed';
      return false;
    } finally {
      if (n === asked) loading.value = null;
    }
  }
  /** Back to live. */
  function close() {
    asked++;
    stop();
    story.value = null;
    id.value = null;
    loading.value = null;
    step.value = 0;
  }

  /**
   * The replay's keys, on the document before anything under it (capture): the map's own arrows
   * pan it, and a focused button would click on Space. True when it was one of them.
   */
  function onKey(e: KeyboardEvent): boolean {
    if (!story.value || e.ctrlKey || e.metaKey || e.altKey) return false;
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]'))
      return false;
    const run: Record<string, () => void> = {
      ArrowLeft: prev,
      ArrowRight: next,
      ' ': toggle,
      Escape: close,
    };
    const fn = run[e.key];
    if (!fn) return false;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat || e.key !== ' ') fn();
    return true;
  }

  /** Space's key-up too: a focused button clicks on it in some browsers. */
  function onKeyUp(e: KeyboardEvent) {
    if (!story.value || e.key !== ' ') return;
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    e.preventDefault();
    e.stopPropagation();
  }

  onBeforeUnmount(stop);
  return {
    story,
    id,
    step,
    playing,
    loading,
    error,
    open,
    close,
    play,
    stop,
    toggle,
    go,
    next,
    prev,
    onKey,
    onKeyUp,
  };
}
