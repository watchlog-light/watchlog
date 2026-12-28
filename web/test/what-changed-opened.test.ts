// SPDX-License-Identifier: AGPL-3.0-only
// One metric, opened from What changed (the design Metric), in words and shapes: the header in
// each platform's words (a Kubernetes workload; a Server fleet's service and container), the
// sentence by kind of metric (CPU uses cores, memory MiB, p95 answers in ms) and by state
// (outside, back inside, inside, near, still learning), the three facts, the pill's line, and
// the chart: blue while inside, amber from the minute it left, the band, the ticks, the time
// labels every 20 minutes and "now", the change and left-its-range lines; no chart without minutes.
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { localHourWords } from '@/lib/anomaly';
import {
  changeChip,
  likelyGap,
  openedChart,
  openedFacts,
  openedHeader,
  openedNotes,
  openedPill,
  openedSentence,
  sentenceKind,
  type OpenedMetric,
} from '@/lib/what-changed-opened';

const i18n = createAppI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? i18n.global.t(k, v ?? {}) : i18n.global.t(k, v ?? {}, n);

// Local times, so HH:MM reads the same in any time zone. 2026-12-08 is a Tuesday.
const at = (h: number, m: number) => new Date(2026, 11, 8, h, m).getTime();
const iso = (h: number, m: number) => new Date(at(h, m)).toISOString();
const NOW = at(15, 39);
const MiB = 1024 * 1024;
/** "On a Tuesday at 14:00": the hour of the week as the viewer's clock says it. */
const when = (s: string) => {
  const w = localHourWords(s);
  return `On a ${w.day} at ${w.hour}`;
};

/** A minute every minute from 14:00 to 15:39: `inside` until 14:30, `outside` after. */
const minutes = (inside: number, outside: number, from = 0, to = 99) =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    from + i <= 30 ? inside : outside + ((from + i) % 2) * 0.1,
  );

const CPU: OpenedMetric = {
  id: 'r1',
  key: 'workload.cpu.usage',
  unit: 'cores',
  peer: null,
  object: { kind: 'workload', name: 'backend', namespace: 'shop', workloadKind: 'Deployment' },
  state: 'outside',
  value: 2.8,
  usualLow: 0.1,
  usualHigh: 0.2,
  since: iso(14, 31),
  until: null,
  ended: false,
  spark: { from: iso(14, 0), step: 60, values: minutes(0.15, 2.6) },
  change: {
    at: iso(14, 29),
    kind: 'rollout',
    name: 'backend',
    namespace: 'shop',
    facts: { from: '2.14.0', to: '2.15.0' },
  },
  likely: 'the rollout of backend, 2.14.0 → 2.15.0',
  alert: { id: '01a19300-0000-7000-8000-000000000042', startedAt: iso(14, 36) },
  kind: 'kubernetes',
  clusterName: 'sample-cluster',
};

const SERVICE_MEMORY: OpenedMetric = {
  ...CPU,
  id: 's1',
  key: 'unit.memory.working_set',
  unit: 'bytes',
  object: { kind: 'workload', name: 'nginx', host: 'demo-server', workloadKind: 'Service' },
  state: 'inside',
  value: 250 * MiB,
  usualLow: 200 * MiB,
  usualHigh: 300 * MiB,
  since: null,
  spark: { from: iso(14, 0), step: 60, values: minutes(240 * MiB, 250 * MiB) },
  change: null,
  likely: null,
  alert: null,
  kind: 'server',
  clusterName: 'demo-docker',
};

const CONTAINER_P95: OpenedMetric = {
  ...CPU,
  id: 'c1',
  key: 'workload.http.latency.p95',
  unit: 'seconds',
  object: {
    kind: 'container',
    name: 'shop-api-1',
    host: 'demo-server',
    composeProject: 'shop',
    composeService: 'api',
  },
  state: 'inside',
  value: 0.9,
  usualLow: 0.12,
  usualHigh: 0.18,
  since: iso(14, 31),
  until: iso(15, 10),
  ended: true,
  spark: {
    from: iso(14, 0),
    step: 60,
    values: Array.from({ length: 100 }, (_, i) => (i <= 30 || i > 70 ? 0.15 : 0.8)),
  },
  change: null,
  likely: null,
  alert: null,
  kind: 'server',
  clusterName: 'demo-docker',
};

const LEARNING: OpenedMetric = {
  ...CPU,
  key: 'workload.memory.working_set',
  unit: 'bytes',
  state: 'learning',
  value: 512 * MiB,
  usualLow: null,
  usualHigh: null,
  since: null,
  change: null,
  likely: null,
  alert: null,
  spark: { from: iso(14, 0), step: 60, values: minutes(500 * MiB, 512 * MiB) },
};

describe('the header', () => {
  it('says a Kubernetes workload in its own words', () => {
    expect(openedHeader(CPU, tr)).toEqual({
      context: 'Workload · shop · sample-cluster',
      title: 'shop/backend · CPU',
    });
  });

  it("says a Server fleet's service, container, server and application", () => {
    expect(openedHeader(SERVICE_MEMORY, tr)).toEqual({
      context: 'Service · demo-server · demo-docker',
      title: 'nginx · Memory',
    });
    expect(openedHeader(CONTAINER_P95, tr)).toEqual({
      context: 'Container · demo-server · demo-docker',
      title: 'api · p95 response time',
    });
    const host = {
      ...SERVICE_MEMORY,
      key: 'host.cpu.utilization',
      unit: 'ratio',
      object: { kind: 'host' as const, name: 'demo-server' },
    };
    expect(openedHeader(host, tr)).toEqual({
      context: 'Server · demo-docker',
      title: 'demo-server · CPU',
    });
    const process = {
      ...SERVICE_MEMORY,
      object: { ...SERVICE_MEMORY.object, name: 'java', workloadKind: 'ProcessGroup' },
    };
    expect(openedHeader(process, tr).context).toBe('Process group · demo-server · demo-docker');
    const app = {
      ...SERVICE_MEMORY,
      object: { kind: 'service' as const, name: 'postgres', id: 'a1' },
    };
    expect(openedHeader(app, tr).context).toBe('Application · demo-docker');
  });
});

describe('the sentence', () => {
  it('says how far out a Kubernetes workload CPU is, the multiple apart', () => {
    const s = openedSentence(CPU, tr, NOW);
    expect(s.text).toBe(
      `${when(CPU.since!)}, backend usually uses 0.1 to 0.2 cores. ` +
        'Since 14:31 it has been using about 2.8 cores: 14× usual.',
    );
    expect(s.parts.filter((p) => p.tone === 'strong').map((p) => p.text)).toEqual([
      '0.1 to 0.2 cores',
      '2.8 cores',
    ]);
    expect(s.parts.find((p) => p.tone === 'factor')?.text).toBe('14×');
  });

  it("says a Server fleet service's memory as usual, at this hour of the week", () => {
    const s = openedSentence(SERVICE_MEMORY, tr, NOW);
    expect(s.text).toBe(
      `${when(new Date(NOW).toISOString())}, nginx usually uses 200 to 300 MiB. ` +
        'It is using 250 MiB now: as usual.',
    );
    expect(s.parts.some((p) => p.tone === 'factor')).toBe(false);
  });

  it("says a container's p95 in the past tense once it ended", () => {
    expect(openedSentence(CONTAINER_P95, tr, NOW).text).toBe(
      `${when(CONTAINER_P95.since!)}, api usually answers in 120 to 180 ms. ` +
        'From 14:31 to 15:10 it answered in 900 ms at its furthest: 5× usual.',
    );
  });

  it('says near the edge, requests, errors, a drop and any other metric in their words', () => {
    const requests = {
      ...CPU,
      key: 'workload.http.requests.rate',
      unit: 'per_second',
      usualLow: 8,
      usualHigh: 12,
      value: 40,
    };
    expect(openedSentence(requests, tr, NOW).text).toContain(
      'backend usually gets 8 to 12 requests/s. Since 14:31 it has been getting about 40 requests/s: 3.3× usual.',
    );
    const errors = {
      ...CPU,
      key: 'workload.http.errors.ratio',
      unit: 'ratio',
      usualLow: 0.01,
      usualHigh: 0.02,
      value: 0.2,
    };
    expect(openedSentence(errors, tr, NOW).text).toContain(
      "usually 1% to 2% of backend's requests fail. Since 14:31 about 20% of them have been failing: 10× usual.",
    );
    const drop = { ...requests, value: 2 };
    expect(openedSentence(drop, tr, NOW).text).toContain('about 2 requests/s: ÷4 usual.');
    const edge = {
      ...CPU,
      key: 'edge.connections.rate',
      unit: 'per_second',
      peer: 'postgres',
      usualLow: 2,
      usualHigh: 4,
      value: 20,
    };
    expect(openedSentence(edge, tr, NOW).text).toContain(
      "backend's connections to postgres is usually 2 to 4/s. Since 14:31 it has been about 20/s: 5× usual.",
    );
    // To zero, and back inside the band while it still lasts: no "÷999+", no "÷0".
    const gone = { ...edge, value: 0 };
    expect(openedSentence(gone, tr, NOW).text).toContain(
      'Since 14:31 it has been at 0/s, outside that range.',
    );
    expect(openedSentence(gone, tr, NOW).text).not.toContain('÷');
    const back = { ...edge, value: 3 };
    expect(openedSentence(back, tr, NOW).text).not.toMatch(/÷|×/);
    const near = { ...SERVICE_MEMORY, state: 'near' as const, value: 299 * MiB };
    expect(openedSentence(near, tr, NOW).text).toContain(
      'It is using 299 MiB now: near the edge of its usual range.',
    );
  });

  it('says it is still learning, with the value now', () => {
    expect(openedSentence(LEARNING, tr, NOW).text).toBe(
      "WatchLog is still learning backend's usual week: each hour of the week needs its own " +
        'data before it can say what is usual for its memory. It is at 512 MiB now.',
    );
  });

  it('knows each kind of metric', () => {
    expect(sentenceKind('workload.cpu.usage', 'cores')).toBe('uses');
    expect(sentenceKind('process.memory.rss', 'bytes')).toBe('uses');
    expect(sentenceKind('node.cpu.utilization', 'ratio')).toBe('other');
    expect(sentenceKind('workload.http.latency.p95', 'seconds')).toBe('p95');
    expect(sentenceKind('edge.http.latency.p95', 'seconds')).toBe('other');
  });
});

describe('the facts and the pill', () => {
  it('outside: now, the usual range, how long', () => {
    expect(openedFacts(CPU, tr, NOW)).toEqual([
      { label: 'Now', value: '2.8 cores' },
      { label: 'Usual range', value: '0.1 – 0.2' },
      { label: 'Outside for', value: '68 min' },
    ]);
    const p = openedPill(CPU, tr, NOW);
    expect(p.tone).toBe('outside');
    expect(p.label).toBe('Outside its usual range');
    expect(p.sub.map((x) => x.text).join('')).toBe('since 14:31 · 68 min so far');
    expect(p.sub.find((x) => x.tone === 'mono')?.text).toBe('14:31');
  });

  it('two usual ranges (ADR-347): the second on its own line, and why there are two', () => {
    const two = { ...SERVICE_MEMORY, busyLow: 400 * 2 ** 20, busyHigh: 500 * 2 ** 20 };
    expect(openedFacts(two, tr, NOW)[1]).toEqual({
      label: 'Usual range',
      value: '200 – 300 MiB',
      second: 'or 400 – 500 MiB',
    });
    expect(openedNotes(two, tr, NOW).learned).toContain(
      'It has two ranges, because the same alert',
    );
    expect(openedNotes(two, tr, NOW).learned).not.toContain('Minutes when another alert');
  });

  it('inside: the state instead of a duration', () => {
    expect(openedFacts(SERVICE_MEMORY, tr, NOW)).toEqual([
      { label: 'Now', value: '250 MiB' },
      { label: 'Usual range', value: '200 – 300 MiB' },
      { label: 'State', value: 'As usual' },
    ]);
    expect(openedPill(SERVICE_MEMORY, tr, NOW)).toEqual({
      tone: 'inside',
      label: 'As usual',
      sub: [],
    });
  });

  it('ended: the furthest and how long it was out', () => {
    expect(openedFacts(CONTAINER_P95, tr, NOW)).toEqual([
      { label: 'Furthest', value: '900 ms' },
      { label: 'Usual range', value: '120 – 180 ms' },
      { label: 'Outside for', value: '39 min' },
    ]);
    const p = openedPill(CONTAINER_P95, tr, NOW);
    expect(p.label).toBe('Back inside its usual range');
    expect(p.sub.map((x) => x.text).join('')).toBe('14:31 to 15:10 · 39 min outside');
  });

  it('learning: no usual range yet', () => {
    expect(openedFacts(LEARNING, tr, NOW)).toEqual([
      { label: 'Now', value: '512 MiB' },
      { label: 'Usual range', value: 'Still learning' },
      { label: 'State', value: 'Learning' },
    ]);
    expect(openedPill(LEARNING, tr, NOW).label).toBe('Still learning');
  });
});

describe('the list', () => {
  it('words the change, the gap, the alert and how usual was learned', () => {
    expect(changeChip(CPU.change!, tr)).toBe('Rollout 2.14.0 → 2.15.0');
    expect(
      changeChip(
        { at: iso(14, 29), kind: 'service_restart', name: 'nginx', host: 'demo-server', facts: {} },
        tr,
      ),
    ).toBe('Nginx restarted');
    expect(likelyGap(CPU, tr)).toBe('2 minutes before it left its range.');
    expect(likelyGap(SERVICE_MEMORY, tr)).toBeNull();
    const n = openedNotes(CPU, tr, NOW);
    expect(n.alert).toBe('Warning · one alert for backend’s CPU, however long it lasts.');
    expect(n.learnedTitle).toBe('How “usual” was learned');
    expect(n.learned).toBe(
      `From backend’s own CPU on the last two ${localHourWords(CPU.since!).day}s at this hour. ` +
        'Minutes when another alert was firing on backend are left out.',
    );
    expect(openedNotes(LEARNING, tr, NOW).learnedTitle).toBe('How “usual” is learned');
  });
});

describe('the chart', () => {
  it('draws the line blue until it left, amber from then, over its band', () => {
    const c = openedChart(CPU, tr, NOW)!;
    expect(c.title).toBe('CPU, cores · 14:00 to now');
    expect(c.aria).toBe('backend CPU: inside its usual range until 14:31, then about 2.8 cores');
    // The blue line runs up to the minute it left; the amber one starts there.
    const leftX = (31 / 99) * 600;
    expect(c.leftX).toBeCloseTo(leftX, 3);
    expect(c.changeX).toBeCloseTo((29 / 99) * 600, 3);
    expect(c.before.startsWith('M0.0 ')).toBe(true);
    expect(c.before.endsWith(`L${leftX.toFixed(1)} ${c.outside.split(' ')[1]}`)).toBe(true);
    expect(c.outside.startsWith(`M${leftX.toFixed(1)} `)).toBe(true);
    expect(c.outside.endsWith('L600.0 ' + c.outside.split(' ').pop())).toBe(true);
    expect(c.after).toBe('');
    // The band sits between 0.1 and 0.2 cores on a 0–3 scale.
    expect(c.yTicks.map((t) => t.label)).toEqual(['3', '2', '1', '0']);
    const zero = c.yTicks.at(-1)!.at;
    const three = c.yTicks[0]!.at;
    expect(c.bands[0]!.y).toBeCloseTo(zero - ((zero - three) * 0.2) / 3, 3);
    expect(c.bands[0]!.h).toBeCloseTo(((zero - three) * 0.1) / 3, 3);
    expect(c.xLabels.map((l) => l.label)).toEqual([
      '14:00',
      '14:20',
      '14:40',
      '15:00',
      '15:20',
      'now',
    ]);
    expect(c.xLabels[0]!.align).toBe('start');
    expect(c.xLabels.at(-1)!.align).toBe('end');
  });

  it('draws it blue again once back inside, a byte and a millisecond scale', () => {
    const c = openedChart(CONTAINER_P95, tr, NOW)!;
    expect(c.before).not.toBe('');
    expect(c.outside).not.toBe('');
    expect(c.after).not.toBe('');
    expect(c.changeX).toBeNull();
    expect(c.yTicks.map((t) => t.label)).toEqual(['1 s', '500 ms', '0']);
    expect(c.title).toBe('p95 response time · 14:00 to now');
    const m = openedChart(SERVICE_MEMORY, tr, NOW)!;
    expect(m.outside).toBe('');
    expect(m.leftX).toBeNull();
    expect(m.yTicks.map((t) => t.label)).toEqual(['300 MiB', '200 MiB', '100 MiB', '0']);
    expect(m.aria).toBe('nginx memory: inside its usual range, 250 MiB now');
  });

  it('draws no band while learning; no chart without minutes', () => {
    const c = openedChart(LEARNING, tr, NOW)!;
    expect(c.bands).toEqual([]);
    expect(c.outside).toBe('');
    expect(openedChart({ ...CPU, spark: null }, tr, NOW)).toBeNull();
    expect(
      openedChart({ ...CPU, spark: { from: iso(14, 0), step: 60, values: [1, null] } }, tr, NOW),
    ).toBeNull();
  });

  it('breaks the line at a missing minute and ends at a time when not now', () => {
    const values: (number | null)[] = minutes(0.15, 2.6);
    values[10] = null;
    const c = openedChart({ ...CPU, spark: { ...CPU.spark!, values } }, tr, at(17, 0))!;
    expect(c.before.match(/M/g)).toHaveLength(2);
    expect(c.xLabels.at(-1)!.label).toBe('15:39');
    expect(c.title).toBe('CPU, cores · 14:00 to 15:39');
  });
});
