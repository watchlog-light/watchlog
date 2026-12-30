// SPDX-License-Identifier: AGPL-3.0-only
// "Start with Pro" on the website leads to paying (ADR-363). Its link opens the sign-up page with
// the plan, the number on the slider and the term (`?plan=pro&servers=4&term=monthly`); the way
// goes on, through GitHub, Google, sign-in and the second factor, as the address of the step
// `/welcome/pro`, which every sign-in page already carries as `redirect`. The three values are
// read strictly, here only: anything else is as if it weren't there.
import type { LocationQuery } from 'vue-router';

export const PRO_STEP_PATH = '/welcome/pro';

export type ProTerm = 'monthly' | 'yearly';
/** What the step starts with when the address says nothing. */
export const START_SERVERS = 4;
/** The slider's end, and the most the website sends; + goes on above it. */
export const SLIDER_END = 60;
/** Where + stops too: four digits still fit the page. */
export const MOST_SERVERS = 9_999;

/** A whole number from 1 to `most`, written plainly ("4": not "04", "4.0" or "4e1"). */
export function readServers(v: unknown, most = MOST_SERVERS): number | undefined {
  if (typeof v !== 'string' || !/^[1-9]\d{0,3}$/.test(v)) return undefined;
  const n = Number(v);
  return n <= most ? n : undefined;
}

export function readTerm(v: unknown): ProTerm | undefined {
  return v === 'monthly' || v === 'yearly' ? v : undefined;
}

/** The step's address with what was chosen, leaving out what wasn't. */
export function proStepPath(choice: { servers?: number; term?: ProTerm }): string {
  const q = new URLSearchParams();
  if (choice.servers !== undefined) q.set('servers', String(choice.servers));
  if (choice.term !== undefined) q.set('term', choice.term);
  const s = q.toString();
  return s ? `${PRO_STEP_PATH}?${s}` : PRO_STEP_PATH;
}

/** A path of this app only, never another site's address. */
export function appPath(v: unknown): string | undefined {
  return typeof v === 'string' && v.startsWith('/') && !/^\/[/\\]/.test(v) ? v : undefined;
}

/** Whether a sign-in leads to the step: its pages say so instead of "Free plan. No card." */
export function leadsToProStep(path: string | undefined): boolean {
  return path === PRO_STEP_PATH || !!path?.startsWith(`${PRO_STEP_PATH}?`);
}

/** Where the website's link leads: the step for `plan=pro`, else nowhere of its own. */
export function proStepOf(query: LocationQuery): string | undefined {
  if (query.plan !== 'pro') return undefined;
  return proStepPath({
    servers: readServers(query.servers, SLIDER_END),
    term: readTerm(query.term),
  });
}

/** Where a sign-in page goes on to: the page that sent here, or the website's chosen plan. */
export function onwardOf(query: LocationQuery): string | undefined {
  return appPath(query.redirect) ?? proStepOf(query);
}
