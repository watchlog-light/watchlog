// SPDX-License-Identifier: AGPL-3.0-only
// The last error line of what an alert says failed (ADR-338): read once when it is shown, from
// the agent, and kept nowhere but on this page. The card, the alert page and "Copy as text" show
// this one line; AI clients get the same one from the same route.
import { ref, watch } from 'vue';
import { api } from '@/api/client';

export function useLastError(alertId: () => string | null) {
  const line = ref<string | null>(null);
  /** The read has ended, with a line or without. */
  const done = ref(false);
  let seq = 0;
  watch(
    alertId,
    async (id) => {
      const mine = ++seq;
      line.value = null;
      done.value = !id;
      if (!id) return;
      let read: string | null = null;
      try {
        read = (await api<{ line: string | null }>(`/alerts/${encodeURIComponent(id)}/last-error`))
          .line;
      } catch {
        // Logs turned off, not allowed, or the agent didn't answer: no line.
      }
      if (mine !== seq) return;
      line.value = read;
      done.value = true;
    },
    { immediate: true },
  );
  return { line, done };
}
