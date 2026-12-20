// SPDX-License-Identifier: AGPL-3.0-only
// The scenario being followed (ADR-314): its id, its step and the occurrence it runs on. It lives
// in the address (`?scenario=` and `?step=` on the step's page) and in this tab's sessionStorage,
// so a page that rewrites its own query keeps it; nothing is sent to the server, which has no
// write route for it. The guide's words (./en.json) join the app's when this chunk loads.
import type { Causes, DemoScenarioOccurrence, DemoScenarios } from '@watchlog/api-types';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import words from './en.json';
import type { StepNo } from './scenarios';

export interface Run {
  id: string;
  /** 1–3 on the app's pages; 4 is the last page. */
  step: StepNo | 4;
  o: DemoScenarioOccurrence;
}

const KEY = 'watchlog.guide';

function stored(): Run | null {
  try {
    const v = globalThis.sessionStorage?.getItem(KEY);
    const r = v ? (JSON.parse(v) as Run) : null;
    return r && typeof r.id === 'string' && r.o?.alertId ? r : null;
  } catch {
    return null;
  }
}

export const run = ref<Run | null>(stored());

export function setRun(r: Run | null): void {
  run.value = r;
  try {
    if (r) globalThis.sessionStorage?.setItem(KEY, JSON.stringify(r));
    else globalThis.sessionStorage?.removeItem(KEY);
  } catch {
    // A browser without storage still follows the address.
  }
}

const FRESH_MS = 30_000;
let scenarios: { at: number; data: Promise<DemoScenarios> } | null = null;

/** Where each scenario last happened; asked again after 30 seconds, or now when `fresh`. */
export function loadScenarios(now = Date.now(), fresh = false): Promise<DemoScenarios> {
  if (!fresh && scenarios && now - scenarios.at < FRESH_MS) return scenarios.data;
  const data = api<DemoScenarios>('/demo/scenarios');
  scenarios = { at: now, data };
  data.catch(() => (scenarios = null));
  return data;
}

const answers = new Map<string, Promise<Causes | null>>();

/** The alert's answer, as its page shows it: the one kept while it fired (ADR-313). */
export function loadCause(o: DemoScenarioOccurrence): Promise<Causes | null> {
  const had = answers.get(o.alertId);
  if (had) return had;
  const q = new URLSearchParams({ cluster: o.clusterId, subject: `alert:${o.alertId}` });
  const p = api<Causes>(`/causes?${q.toString()}`).catch(() => null);
  answers.set(o.alertId, p);
  return p;
}

/** Forgets what was loaded (tests). */
export function forgetLoaded(): void {
  scenarios = null;
  answers.clear();
}

let merged = false;

/** Adds the guide's words to the app's, once (they ship in this chunk only). */
export function useGuideWords(): void {
  const i18n = useI18n({ useScope: 'global' });
  if (merged && i18n.te('guide.picker.title')) return;
  i18n.mergeLocaleMessage('en', words);
  merged = true;
}
