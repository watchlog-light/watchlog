// SPDX-License-Identifier: AGPL-3.0-only
export * from './log-lines.js';
// Types of index.js (plain JavaScript, so the backend's image runs it as it is).
export type Facts = Record<string, string | number | null>;

/** The headline templates, by code (causes.headline.<code> in the dashboard). */
export declare const HEADLINES: Record<string, string>;
export declare function formatBytes(v: number): string;
export declare function formatSeconds(v: number): string;
export declare function formatCores(v: number): string;
export declare function formatEvery(s: number): string;
/** How far a clock is off: "3 minutes", "2 hours", "40 days". */
export declare function formatOff(seconds: number): string;
/** "08:50", or "08:50 UTC" with `utc`; "Nov 10, 08:50" on another day than `now`. */
export declare function formatClock(iso: string, utc?: boolean, now?: number): string;
/** Facts as the sentences show them: `p95Ms` → `p95`, `limitBytes` → `limit`, `at` → `time`… */
export declare function causeValues(
  facts: Facts,
  opts?: { utc?: boolean; now?: number },
): Record<string, unknown>;
/** A count with its noun: "1 session", "3 sessions". */
export declare function counted(n: number, one: string, many?: string): string;
/** A text whose "[[one/many]]" pairs follow the number right before each. */
export declare function counts(text: string): string;
/** The count that picks a sentence's form: `facts.n` when it is a number. */
export declare function pluralOf(facts: Facts): number | undefined;
/** A template with its values, as vue-i18n renders the subset the headlines use. */
export declare function renderTemplate(
  template: string,
  values?: Record<string, unknown>,
  plural?: number,
): string;
/** A headline in English; null for a code without a template here (`app_finding`). */
export declare function headlineText(
  sentence: { code: string; facts: Facts },
  opts?: { utc?: boolean; now?: number },
): string | null;
