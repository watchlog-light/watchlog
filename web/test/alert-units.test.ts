// SPDX-License-Identifier: AGPL-3.0-only
// A rule's threshold as people read and type it (1.11.2, ADR-275): a certificate's expiry in
// days, not 1209600 s or 1209600000 ms; a long query in minutes; a latency in milliseconds;
// a small rate never as 0.
import { describe, expect, it } from 'vitest';
import { durationText, formatValueIn, fromInput, inputUnit, toInput } from '@/lib/alerts';

describe('alert units', () => {
  it('reads a threshold in its own unit, and a small value as itself', () => {
    expect(formatValueIn(1_209_600, 'seconds')).toBe('14 days');
    expect(formatValueIn(300, 'seconds')).toBe('5 min');
    expect(formatValueIn(0.5, 'seconds')).toBe('500 ms');
    expect(formatValueIn(0.000015, 'per_second')).toBe('0.000015/s');
    expect(formatValueIn(0.05, 'ratio')).toBe('5%');
    expect(formatValueIn(0.000015, 'ratio')).toBe('0.0015%');
    expect(durationText(509_063.02)).toBe('5.9 days');
  });

  it('types a duration in the unit it is counted in', () => {
    const cert = 'nginx.certificate.expiry';
    expect(inputUnit('seconds', cert)).toBe('days');
    expect(toInput(1_209_600, 'seconds', cert)).toBe(14);
    expect(fromInput(14, 'seconds', cert)).toBe(1_209_600);
    expect(inputUnit('seconds', 'cert.expires_in')).toBe('days');
    expect(toInput(86_400, 'seconds', 'mongodb.oplog.window')).toBe(24);
    expect(toInput(300, 'seconds', 'postgres.query.longest')).toBe(5);
    expect(fromInput(5, 'seconds', 'postgres.query.longest')).toBe(300);
    expect(toInput(30, 'seconds', 'mysql.replication.lag')).toBe(30);
    // Latencies stay in milliseconds, other units as before.
    expect(toInput(0.5, 'seconds', 'service.connect.time')).toBe(500);
    expect(inputUnit('ratio', cert)).toBe('ratio');
    expect(fromInput(95, 'ratio')).toBe(0.95);
  });
});
