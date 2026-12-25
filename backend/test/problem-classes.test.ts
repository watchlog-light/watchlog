// SPDX-License-Identifier: AGPL-3.0-only
// The class table (ADR-334): every rule WatchLog ships has a class, and only questions are
// questions. The Enterprise rules are checked in ee/backend/test/problem-classes.test.ts.
import { describe, expect, it } from 'vitest';
import { ANOMALY_RULE } from '../src/modules/anomaly/alerts.js';
import { DEFAULT_RULES } from '../src/modules/alerts/rules.js';
import { alertDefaultsFor } from '../src/modules/integrations/alert-defaults.js';
import { INTEGRATION_TYPES } from '../src/modules/integrations/collector-config.js';
import {
  applicationClass,
  CLASS_OF,
  problemClass,
  type ProblemClass,
} from '../src/modules/overview/classes.js';
import { UPTIME_RULES } from '../src/modules/uptime/alerts.js';

const shipped = [
  ...[...DEFAULT_RULES, ANOMALY_RULE, ...UPTIME_RULES].map((r) => r.key),
  ...INTEGRATION_TYPES.flatMap((t) => alertDefaultsFor(t).map((d) => d.key)),
];

describe('the class table', () => {
  it('has a class for every rule the product ships', () => {
    expect(shipped.length).toBeGreaterThan(80);
    expect([...new Set(shipped)].filter((k) => !CLASS_OF.has(k))).toEqual([]);
  });

  it('gives what stops or fails, slows, runs out and asks its own class', () => {
    const cases: [ProblemClass, string[]][] = [
      [
        'broken',
        [
          'k8s.pod.crashloop',
          'k8s.container.oomkilled',
          'k8s.pod.pending',
          'k8s.pod.imagepull',
          'k8s.deployment.unavailable',
          'k8s.node.notready',
          'server.unit.failed',
          'server.process.gone',
          'docker.container.exited',
          'docker.container.unhealthy',
          'job.failed',
          'job.missed',
          'uptime.down',
          'cert.problem',
          'network.connections.failed',
        ],
      ],
      ['slower', ['anomaly.unusual', 'node.cpu.high', 'redis_evicting', 'mongodb_collscan_rate']],
      ['soon', ['postgres_slot_fills_disk', 'mysql_binlog_fills_disk', 'rabbitmq_watermark_soon']],
      ['question', ['egress.raw_ip', 'egress.new_destination', 'egress.large_upload_new']],
    ];
    for (const [cls, keys] of cases)
      for (const k of keys) expect([k, problemClass(k)]).toEqual([k, cls]);
    expect([...CLASS_OF].filter(([, c]) => c === 'question').map(([k]) => k)).toHaveLength(3);
  });

  it('reads a date: a certificate runs out until it has expired, a disk when its day is known', () => {
    for (const k of ['cert.expiring', 'uptime.cert_expiring', 'nginx_certificate_expiring']) {
      expect(problemClass(k, { value: 11 * 86_400 })).toBe('soon');
      expect(problemClass(k, { value: -60 })).toBe('broken');
    }
    for (const k of ['node.disk.usage', 'k8s.pvc.usage']) {
      expect(problemClass(k, { value: 0.9 })).toBe('slower');
      expect(problemClass(k, { value: 0.9, fullInSeconds: 3 * 86_400 })).toBe('soon');
    }
  });

  it("puts a rule people wrote under 'works, but slower', and an application by its health", () => {
    expect(problemClass(null)).toBe('slower');
    expect(applicationClass('critical', 'unreachable')).toBe('broken');
    expect(applicationClass('warning', 'evicting')).toBe('slower');
    expect(applicationClass('critical', 'slot_fills_disk')).toBe('soon');
  });
});
