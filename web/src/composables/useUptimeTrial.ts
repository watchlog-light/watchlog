// SPDX-License-Identifier: AGPL-3.0-only
// The try of an address as it is typed (ADR-290): POST /uptime/trials a while after the last
// keystroke, once, then its answer polled for at most 25 s. Nothing is saved, and it needs no
// verified address. The add-monitor page and the onboarding's first monitor use it.
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, ApiError } from '@/api/client';
import { canSave, type MonitorBody, type TrialResult } from '@/lib/uptime';

export interface Trial {
  state: 'idle' | 'trying' | 'done' | 'error';
  result?: TrialResult;
  error?: string;
}

/** An API error's words, for the person. */
export function problemText(err: unknown): string {
  if (err instanceof ApiError) return err.problem?.detail ?? err.problem?.title ?? err.message;
  return String(err);
}

export function useUptimeTrial(body: Ref<MonitorBody>, allowed: () => boolean, waitMs = 900) {
  const trial = ref<Trial>({ state: 'idle' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  onBeforeUnmount(() => {
    clearTimeout(timer);
    seq++;
  });
  watch(
    () =>
      JSON.stringify([body.value.kind, body.value.target, body.value.keyword, body.value.checker]),
    () => {
      clearTimeout(timer);
      const mine = ++seq;
      if (!allowed() || !canSave(body.value)) {
        trial.value = { state: 'idle' };
        return;
      }
      timer = setTimeout(() => void run(mine), waitMs);
    },
  );

  async function run(mine: number) {
    trial.value = { state: 'trying' };
    try {
      // A try is the check alone: no name, channels or down-after.
      const b = body.value;
      const tried = { kind: b.kind, target: b.target, intervalS: b.intervalS, checker: b.checker };
      const { id } = await api<{ id: string }>('/uptime/trials', {
        method: 'POST',
        body: b.keyword !== undefined ? { ...tried, keyword: b.keyword } : tried,
      });
      for (let i = 0; i < 25 && mine === seq; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (mine !== seq) return;
        const r = await api<{ done: boolean; result: TrialResult | null }>(`/uptime/trials/${id}`);
        if (r.done && r.result) {
          trial.value = { state: 'done', result: r.result };
          return;
        }
      }
      if (mine === seq) trial.value = { state: 'idle' };
    } catch (err) {
      if (mine !== seq) return;
      // Too many tries in a minute: the next keystroke tries again.
      if (err instanceof ApiError && err.status === 429) trial.value = { state: 'idle' };
      else trial.value = { state: 'error', error: problemText(err) };
    }
  }

  /** The certificate's days left, from the try. */
  const certDays = computed(() => {
    const n = trial.value.result?.cert?.notAfter;
    return n ? Math.floor((n - Date.now()) / 86_400_000) : null;
  });

  return { trial, certDays };
}
