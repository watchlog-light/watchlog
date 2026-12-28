// SPDX-License-Identifier: AGPL-3.0-only
// The dots on the Security page's lanes: each sets off at its own moment and is gone once it
// arrived, so the page holds only the ones on their way (a handful, not the whole half minute).
// Nothing runs while the page is paused, hidden or scrolled away, nor with reduced motion.
import { getCurrentScope, onScopeDispose, ref, watch, type Ref } from 'vue';
import type { Dot } from '@/lib/security';
import type { Motion } from './useMotion';

const TICK_MS = 250;

export function useLaneDots(dots: Ref<Record<string, Dot[]>>, motion: Ref<Motion>) {
  /** On their way, by lane. */
  const moving = ref<Record<string, Dot[]>>({});
  let queue: { lane: string; dot: Dot }[] = [];
  let elapsed = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function tick() {
    elapsed += TICK_MS / 1000;
    const due = queue.filter((q) => q.dot.delay <= elapsed);
    if (!due.length) return;
    queue = queue.filter((q) => q.dot.delay > elapsed);
    const next = { ...moving.value };
    for (const { lane, dot } of due) next[lane] = [...(next[lane] ?? []), dot];
    moving.value = next;
  }

  /** A dot arrived. */
  function arrived(lane: string, key: string) {
    const rest = (moving.value[lane] ?? []).filter((d) => d.key !== key);
    moving.value = { ...moving.value, [lane]: rest };
  }

  // A new answer takes the place of what hadn't set off yet; what is on its way goes on.
  watch(
    dots,
    (all) => {
      elapsed = 0;
      queue = Object.entries(all).flatMap(([lane, its]) => its.map((dot) => ({ lane, dot })));
    },
    { immediate: true },
  );
  watch(
    motion,
    (m) => {
      clearInterval(timer);
      timer = undefined;
      if (m === 'on') timer = setInterval(tick, TICK_MS);
      if (m === 'off') moving.value = {};
    },
    { immediate: true },
  );
  if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));
  return { moving, arrived };
}
