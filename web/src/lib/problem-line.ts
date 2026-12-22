// SPDX-License-Identifier: AGPL-3.0-only

/** Further than any chart's window reaches: a year on each side, in milliseconds. */
const FAR = 366 * 86_400_000;

/**
 * The ECharts visual map that colours series `i`'s line by time: `quiet` outside the problem,
 * `loud` within it (`to` null: still going). Times are in seconds.
 *
 * Every range has two ends. ECharts makes the line's gradient from the ranges' ends, and leaves
 * out those of a range that is open on one side: a problem that still goes on had none left, and
 * the line wasn't drawn at all.
 */
export function problemMap(
  i: number,
  problem: { from: number; to: number | null },
  quiet: string,
  loud: string,
) {
  const from = problem.from * 1000;
  const to = problem.to === null ? null : problem.to * 1000;
  return {
    type: 'piecewise' as const,
    show: false,
    dimension: 0,
    seriesIndex: i,
    pieces: [
      { gte: from - FAR, lt: from, color: quiet },
      { gte: from, lte: to ?? from + FAR, color: loud },
      ...(to === null ? [] : [{ gt: to, lte: to + FAR, color: quiet }]),
    ],
  };
}
