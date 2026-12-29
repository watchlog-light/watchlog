// SPDX-License-Identifier: AGPL-3.0-only
// The CPU of the server or node an attack is on, over the attack's own time and not the page's
// range (ADR-357): the time line below the drawing. Without an answer the markers stand alone.
import type { RangeQueryRequest, RangeQueryResponse } from '@watchlog/api-types';
import type { SecuritySide } from '@watchlog/security-words';
import { shallowRef } from 'vue';
import { api } from '@/api/client';
import type { Span } from '@/lib/attack';

export interface CpuLine {
  node: string;
  step: number;
  points: (number | null)[][];
}

export function useAttackCpu() {
  const cpu = shallowRef<CpuLine | null>(null);
  let round = 0;
  async function load(
    clusterId: string,
    side: SecuritySide,
    node: string | null,
    window: Span,
  ): Promise<void> {
    const mine = ++round;
    if (!node) {
      cpu.value = null;
      return;
    }
    const body: RangeQueryRequest = {
      clusterId,
      ...(side === 'servers'
        ? { metric: 'host.cpu.utilization', scope: { host: node } }
        : { metric: 'node.cpu.utilization', scope: { node } }),
      from: Math.floor(window.from / 1000),
      to: Math.ceil(window.to / 1000),
    };
    try {
      const got = await api<RangeQueryResponse>('/query/range', { method: 'POST', body });
      if (mine !== round) return;
      cpu.value = { node, step: got.step, points: got.series[0]?.points ?? [] };
    } catch {
      // The drawing and the steps matter more than the chart: the last one stays.
      if (mine === round && cpu.value?.node !== node) cpu.value = null;
    }
  }
  return { cpu, load };
}
