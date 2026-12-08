// SPDX-License-Identifier: AGPL-3.0-only
// A metric's value as people read it, in an alert's title and why line, its stored summary,
// every channel's message, the API and MCP (1.11.2). A value that isn't zero never reads as
// zero (0.000015/s, not 0/s); a duration reads in the unit it is counted in (5.9 days, not
// 509063.02 s); a certificate's expiry says how long is left and on which day.

/** Certificate expiry metrics: seconds until the certificate's notAfter. */
export const EXPIRY_METRICS: ReadonlySet<string> = new Set([
  'cert.expires_in',
  'nginx.certificate.expiry',
  'traefik.certificate.expiry',
]);

/**
 * A number with two decimals at most, and two significant digits below 1 so that a small
 * value stays visible: 0.000015, never 0 or 1.5e-5.
 */
export function plainNumber(v: number): string {
  const a = Math.abs(v);
  if (a === 0 || !Number.isFinite(v)) return Number.isFinite(v) ? '0' : String(v);
  if (a >= 1) return String(Math.round(v * 100) / 100);
  const decimals = Math.min(12, 1 - Math.floor(Math.log10(a)));
  return String(Number(v.toFixed(decimals)));
}

const tenths = (v: number) => (v < 10 ? Math.round(v * 10) / 10 : Math.round(v));

/** "350 ms", "4.5 s", "12 min", "3.2 h", "5.9 days": a duration in seconds. */
export function durationText(seconds: number): string {
  const a = Math.abs(seconds);
  const sign = seconds < 0 ? '-' : '';
  if (a === 0) return '0 s';
  if (a < 1) return `${sign}${plainNumber(a * 1000 < 1 ? a * 1000 : Math.round(a * 1000))} ms`;
  if (a < 90) return `${sign}${tenths(a)} s`;
  if (a < 90 * 60) return `${sign}${Math.round(a / 60)} min`;
  if (a < 48 * 3600) return `${sign}${tenths(a / 3600)} h`;
  return `${sign}${tenths(a / 86_400)} days`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "14 Dec", or "3 Jan 2027" when the year isn't the current one (UTC). */
export function dayText(at: number, now: number): string {
  const d = new Date(at);
  const year =
    d.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year}`;
}

/** "5.9 days left, expires 14 Dec", or "expired 2 days ago, on 6 Dec". */
export function expiryText(secondsLeft: number, now: number): string {
  const at = now + secondsLeft * 1000;
  return secondsLeft < 0
    ? `expired ${durationText(-secondsLeft)} ago, on ${dayText(at, now)}`
    : `${durationText(secondsLeft)} left, expires ${dayText(at, now)}`;
}

const UNITS: Record<string, (v: number) => string> = {
  ratio: (v) => {
    const pct = v * 100;
    return `${Math.abs(pct) >= 1 ? Math.round(pct * 10) / 10 : plainNumber(pct)} %`;
  },
  bytes: (v) =>
    v >= 2 ** 30 ? `${(v / 2 ** 30).toFixed(2)} GiB` : `${Math.round(v / 2 ** 20)} MiB`,
  bytes_per_second: (v) =>
    v >= 2 ** 20 ? `${(v / 2 ** 20).toFixed(1)} MiB/s` : `${Math.round(v / 2 ** 10)} KiB/s`,
  cores: (v) => `${v.toFixed(2)} cores`,
  seconds: durationText,
  per_second: (v) => `${plainNumber(v)}/s`,
};

/**
 * A value of a catalog metric. With the metric and the time it was read, a certificate's
 * expiry says what is left and the day; a threshold (no metric) is the bare duration.
 */
export function formatMetricValue(
  v: number,
  unit: string | null,
  opts: { metric?: string | null; now?: number } = {},
): string {
  if (opts.metric && EXPIRY_METRICS.has(opts.metric)) return expiryText(v, opts.now ?? Date.now());
  return (unit && UNITS[unit]?.(v)) ?? plainNumber(v);
}
