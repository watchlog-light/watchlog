// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// How a replay runs through an attack, and how long a past one lasted.
import type { AttackItem } from '@watchlog/security-words';

/** The whole attack in about twelve seconds, whether it took minutes or days. */
export const REPLAY_MS = 12_000;

/** Where a replay stops by: its start, each moment, its end; each once, in order. */
export const stopsOf = (window: { from: number; to: number }, moments: number[]): number[] =>
  [...new Set([window.from, ...moments, window.to])]
    .filter((t) => t >= window.from && t <= window.to)
    .sort((a, b) => a - b);

/**
 * The moment shown when `part` (0–1) of the replay is over. Half of the time is spread as the
 * attack's own was, half evenly over its moments: four things within one minute of a day are
 * still seen one after the other.
 */
export function replayAt(stops: number[], part: number): number {
  const first = stops[0] ?? 0;
  const last = stops.at(-1) ?? first;
  const whole = last - first;
  if (whole <= 0 || part >= 1) return last;
  let left = Math.max(0, part);
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1]!, stops[i]!];
    const share = 0.5 * ((b - a) / whole) + 0.5 / (stops.length - 1);
    if (left < share) return a + (left / share) * (b - a);
    left -= share;
  }
  return last;
}

/** How long they were inside, in ms: until the last of what they had there was gone or frozen. */
export function lastedOf(beganAt: string, items: AttackItem[]): number | null {
  const ends = items
    .filter((i) => i.link === 'sign' || i.link === 'linked')
    .flatMap((i) => i.frozen ?? i.over ?? [])
    .map((iso) => Date.parse(iso));
  if (!ends.length) return null;
  const ms = Math.max(...ends) - Date.parse(beganAt);
  return ms > 0 ? ms : null;
}
