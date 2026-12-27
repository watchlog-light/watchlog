// SPDX-License-Identifier: AGPL-3.0-only
// dns_failing and packet_loss (ADR-337): the network under its calls. dns_failing is the DNS
// server that answers with an error or not at all, for this object and others: a name that
// doesn't exist is dns_nxdomain's. packet_loss is a lead only: segments are sent again for many
// reasons, and the kernel doesn't say which.
import { DNS_ERROR_RATIO, shortName } from '../checks.js';
import type { Evidence } from '../evidence.js';
import { edgeObject, focusObject } from '../resolve.js';
import type { Match, Rule } from '../rules.js';
import type { Facts } from '../types.js';
import { iso } from './common.js';
import { isUnit } from './unit.js';

/** At least this many failed lookups a minute, and others that see the same. */
export const DNS_MIN_PER_MINUTE = 2;
export const DNS_OTHERS = 2;

const applies: Rule['applies'] = (f) =>
  ['pod', 'workload', 'container', 'compose_service'].includes(f.kind) || isUnit(f.kind);

export const dnsFailing: Rule = {
  code: 'dns_failing',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    if (ev.map.mode !== 'flows' || ev.gone) return null;
    let lookups = 0;
    let failed = 0;
    for (const d of ev.map.dns) {
      lookups += d.requestsPerSecond;
      failed += d.servfailPerSecond + d.timeoutPerSecond;
    }
    const perMinute = Math.round(failed * 60);
    if (perMinute < DNS_MIN_PER_MINUTE || failed / Math.max(lookups, failed) < DNS_ERROR_RATIO)
      return null;
    const others = ev.map.dnsOthers?.failing ?? 0;
    const several = others >= DNS_OTHERS;
    const facts: Facts = { name: shortName(ev), perMinute, others };
    const since = ev.map.dnsFailingSince ?? null;
    return {
      code: 'dns_failing',
      facts,
      since,
      chain: [
        {
          object: focusObject(ev.focus, ev.platform)!,
          source: 'dns',
          code: several ? 'dns_failing_others' : 'dns_failing',
          facts: several ? { perMinute, others } : { perMinute },
          at: null,
          since,
          next: null,
        },
      ],
      complete: several,
      headline: { code: several ? 'dns_failing_others' : 'dns_failing', facts },
      // A program that exits because it can't look a name up exits because of this.
      ...(several ? { covers: ['crash_exit', 'readiness_failing', 'liveness_killed'] } : {}),
    };
  },
  explains: ['dns'],
};

/** Of its segments, this share is sent again, and this many times the edge's usual share. */
export const LOSS_SHARE = 0.02;
export const LOSS_FACTOR = 5;

export const packetLoss: Rule = {
  code: 'packet_loss',
  platforms: ['kubernetes', 'server'],
  applies,
  match(ev: Evidence): Match | null {
    const l = ev.loss;
    if (!l || l.share < LOSS_SHARE || l.share < LOSS_FACTOR * l.usual) return null;
    const pct = Math.round(l.share * 1000) / 10;
    const name = shortName(ev);
    const object = l.edge
      ? edgeObject(l.edge, ev.map.nodes, ev.platform)
      : focusObject(ev.focus, ev.platform)!;
    const target = l.edge ? object.name.split(' → ')[1]! : null;
    return {
      code: 'packet_loss',
      facts: { name, target, pct },
      since: iso(l.since),
      chain: [
        {
          object,
          source: 'service_map',
          code: 'packets_resent',
          facts: { pct },
          at: null,
          since: iso(l.since),
          next: null,
        },
      ],
      complete: false,
      headline: target
        ? { code: 'packet_loss', facts: { name, target, pct } }
        : { code: 'packet_loss_all', facts: { name, pct } },
    };
  },
  explains: ['dependencies'],
};
