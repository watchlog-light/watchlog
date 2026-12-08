// SPDX-License-Identifier: AGPL-3.0-only
// An alert's value as people read it (1.11.2, ADR-275): a value that isn't zero never reads
// as zero (MongoDB's eviction alert said "0/s"), a duration reads in its own unit (an Nginx
// certificate said "509063.02 s"), and a certificate's expiry says what is left and the day.
import { describe, expect, it } from 'vitest';
import { alertText } from '../src/modules/alerts/text.js';
import {
  durationText,
  expiryText,
  formatMetricValue,
  plainNumber,
} from '../src/modules/alerts/values.js';

/** 2026-12-08 21:52 UTC, when the reviewer's dashboard was read. */
const NOW = Date.UTC(2026, 11, 8, 21, 52);

describe('alert values', () => {
  it('never rounds a value that is not zero to zero', () => {
    expect(plainNumber(0)).toBe('0');
    expect(plainNumber(0.000015)).toBe('0.000015');
    expect(plainNumber(0.0000079)).toBe('0.0000079');
    expect(plainNumber(0.25)).toBe('0.25');
    expect(plainNumber(12.345)).toBe('12.35');
    // The rate MongoDB's eviction alert showed as "0/s".
    expect(formatMetricValue(0.000015, 'per_second')).toBe('0.000015/s');
    expect(formatMetricValue(0.000015, 'ratio')).toBe('0.0015 %');
    expect(formatMetricValue(0.1, 'ratio')).toBe('10 %');
    expect(formatMetricValue(0, 'ratio')).toBe('0 %');
    expect(formatMetricValue(0.004, null)).toBe('0.004');
  });

  it('reads a duration in its own unit', () => {
    expect(durationText(0.35)).toBe('350 ms');
    expect(durationText(0.0004)).toBe('0.4 ms');
    expect(durationText(4.52)).toBe('4.5 s');
    expect(durationText(45)).toBe('45 s');
    expect(durationText(300)).toBe('5 min');
    expect(durationText(7200)).toBe('2 h');
    expect(durationText(11_520)).toBe('3.2 h');
    expect(durationText(509_063.02)).toBe('5.9 days');
    expect(durationText(30 * 86_400)).toBe('30 days');
    // Every metric in seconds: a long query, a replication lag, an oplog window.
    expect(formatMetricValue(420, 'seconds')).toBe('7 min');
    expect(formatMetricValue(1.234, 'seconds')).toBe('1.2 s');
    expect(formatMetricValue(129_600, 'seconds')).toBe('36 h');
  });

  it("a certificate's expiry: what is left and the day; its threshold in days", () => {
    expect(
      formatMetricValue(509_063.02, 'seconds', { metric: 'nginx.certificate.expiry', now: NOW }),
    ).toBe('5.9 days left, expires 14 Dec');
    expect(
      formatMetricValue(20 * 86_400, 'seconds', {
        metric: 'traefik.certificate.expiry',
        now: Date.UTC(2026, 11, 20),
      }),
    ).toBe('20 days left, expires 9 Jan 2027');
    expect(expiryText(-2 * 86_400, NOW)).toBe('expired 2 days ago, on 6 Dec');
    expect(formatMetricValue(14 * 86_400, 'seconds')).toBe('14 days');
  });

  it("the alert's words: the certificate rule, and a rule counted in minutes", () => {
    const cert = alertText({
      ruleKey: null,
      ruleName: 'Nginx certificate expires within 14 days',
      metric: 'nginx.certificate.expiry',
      labels: { service: 's1', service_name: 'shop/web' },
      details: { value: 509_063.02, op: '<', threshold: 1_209_600, unit: 'seconds' },
      cluster: { name: 'review-k8s' },
      now: NOW,
    });
    expect(cert).toEqual({
      title: 'Nginx certificate expires within 14 days: shop/web',
      why: '5.9 days left, expires 14 Dec · threshold 14 days',
    });
    const query = alertText({
      ruleKey: null,
      ruleName: 'PostgreSQL query running over 5 minutes',
      metric: 'postgres.query.longest',
      labels: { service: 's2', service_name: 'billing/db' },
      details: { value: 420, op: '>', threshold: 300, unit: 'seconds' },
      cluster: { name: 'docker-01' },
      now: NOW,
    });
    expect(query).toEqual({
      title: 'PostgreSQL query running over 5 minutes: billing/db at 7 min',
      why: 'above 5 min',
    });
  });
});
