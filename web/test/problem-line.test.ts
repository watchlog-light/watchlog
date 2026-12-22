// SPDX-License-Identifier: AGPL-3.0-only
import { LineChart } from 'echarts/charts';
import { GridComponent, VisualMapComponent } from 'echarts/components';
import { init, use } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { problemMap } from '@/lib/problem-line';

use([LineChart, GridComponent, VisualMapComponent, SVGRenderer]);

const START = 1_800_000_000;
const min = (n: number) => START + n * 60;

/** The colours of the line ECharts really draws over an hour, from left to right. */
function drawn(problem: { from: number; to: number | null }): string[] {
  const chart = init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 200 });
  try {
    chart.setOption({
      animation: false,
      xAxis: { type: 'time', min: min(0) * 1000, max: min(60) * 1000 },
      yAxis: {},
      visualMap: [problemMap(0, problem, 'grey', 'red')],
      series: [
        {
          type: 'line',
          showSymbol: false,
          data: Array.from({ length: 61 }, (_, i) => [min(i) * 1000, i]),
        },
      ],
    });
    const svg = chart.renderToSVGString();
    expect(svg).toMatch(/<path[^>]*stroke="url\(#/);
    // The first and the last stop lie outside the drawing.
    const stops = [...svg.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1]!).slice(1, -1);
    const name = (c: string) =>
      c === 'rgb(128,128,128)' ? 'grey' : c === 'rgb(255,0,0)' ? 'red' : c;
    return stops.map(name).filter((c, i, all) => c !== all[i - 1]);
  } finally {
    chart.dispose();
  }
}

// An alert that still fired had no line at all in its chart (1.25.0, 1.26.0).
describe("a problem's line, drawn by ECharts", () => {
  it('is neutral, then coloured, while the problem goes on', () => {
    expect(drawn({ from: min(40), to: null })).toEqual(['grey', 'red']);
  });
  it('is neutral again after it', () => {
    expect(drawn({ from: min(20), to: min(40) })).toEqual(['grey', 'red', 'grey']);
  });
  it('is coloured throughout when the problem began before the window', () => {
    expect(drawn({ from: min(-90), to: null })).toEqual(['red']);
  });
});
