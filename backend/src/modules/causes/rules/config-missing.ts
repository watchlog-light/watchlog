// SPDX-License-Identifier: AGPL-3.0-only
// config_missing (ADR-337): what it needs to start isn't there. Kubernetes: the Secret, ConfigMap,
// key or service account the kubelet or the controller names (CreateContainerConfigError,
// FailedMount, FailedCreate). Servers: the EnvironmentFile systemd couldn't load
// (Result=resources) and the agent found missing. WatchLog never reads a Secret or a ConfigMap:
// the names come from the refusal itself. Docker has no form: `docker run --env-file` fails on
// the operator's terminal and never reaches the agent.
//
// Near miss: a Secret created seconds after the pod. The kubelet retries, the pod starts, and a
// pod that is up is never looked at.
import type { Evidence } from '../evidence.js';
import { maskHome } from '../log-lines.js';
import type { Match, Rule } from '../rules.js';
import { shortName } from '../checks.js';
import type { Facts, Sentence } from '../types.js';
import { again, iso } from './common.js';
import { cannotStart, podsDown, REFUSED_MS, saidOf, still, waitingStep } from './starting.js';
import { isUnit, unitFailedAt, unitRef, unitSince } from './unit.js';

/** The kubelet's word for a kind, as Kubernetes writes it. */
const KIND: Record<string, string> = {
  secret: 'Secret',
  configmap: 'ConfigMap',
  serviceaccount: 'ServiceAccount',
};

/** What a refusal says is missing, or null. */
export function missingRef(text: string): Sentence | null {
  const key = /couldn't find key (\S+) in (Secret|ConfigMap) (?:[^\s/]+\/)?(\S+)/.exec(text);
  if (key)
    return {
      code: 'config_missing_key',
      facts: { key: key[1]!, kind: key[2]!, ref: key[3]! },
    };
  const only = /references non-existent (secret|config) key: (\S+)/.exec(text);
  if (only)
    return {
      code: 'config_missing_item',
      facts: { key: only[2]!, kind: only[1] === 'secret' ? 'Secret' : 'ConfigMap' },
    };
  const gone = /\b(secret|configmap|serviceaccount) "([^"\s]+)" not found/i.exec(text);
  if (gone)
    return {
      code: 'config_missing',
      facts: { kind: KIND[gone[1]!.toLowerCase()]!, ref: gone[2]! },
    };
  return null;
}

/** The controller can't make the pod for want of its service account: no pod says it. */
function refused(ev: Evidence, name: string): Match | null {
  const w = waitingStep(ev);
  if (!w) return null;
  for (const e of ev.events) {
    if (e.reason !== 'FailedCreate' || !still(ev, e, REFUSED_MS)) continue;
    const m = missingRef(e.message);
    if (!m) continue;
    const facts: Facts = { name, ...m.facts };
    return {
      code: 'config_missing',
      facts,
      since: e.firstSeen,
      again: again(ev, e.lastSeen),
      chain: [
        w,
        {
          object: w.object,
          source: 'kubernetes',
          ...m,
          at: null,
          since: e.firstSeen,
          next: null,
        },
      ],
      complete: true,
      headline: { code: m.code, facts },
    };
  }
  return null;
}

function kube(ev: Evidence): Match | null {
  const name = shortName(ev);
  for (const p of podsDown(ev)) {
    for (const said of saidOf(ev, p, ['Failed', 'FailedMount'])) {
      const m = missingRef(said.text);
      if (!m) continue;
      const facts: Facts = { name, ...m.facts };
      return cannotStart(ev, p, said, {
        code: 'config_missing',
        facts,
        step: m,
        headline: { code: m.code, facts },
      });
    }
  }
  return refused(ev, name);
}

function unit(ev: Evidence): Match | null {
  const u = ev.unit;
  const f = u?.problem ? u.failure : null;
  if (!u || !f || f.result !== 'resources') return null;
  // An agent before 1.30.2 named the file; since then systemd's own line says that one is missing.
  const path = f.what === 'environment_file' && f.name ? maskHome(f.name) : null;
  const said = ev.log?.code === 'env_file_missing';
  if (!path && !said) return null;
  const facts: Facts = path ? { name: u.name, path } : { name: u.name };
  const code = path ? 'config_missing_file' : 'config_missing_file_any';
  return {
    code: 'config_missing',
    facts,
    since: unitSince(ev, u),
    chain: [
      {
        object: unitRef(u),
        source: path ? 'metrics' : 'log',
        code,
        facts: path ? { path } : {},
        at: null,
        since: iso(unitFailedAt(u)),
        next: null,
      },
    ],
    complete: true,
    headline: { code, facts },
    covers: ['crash_exit', 'job_failed', 'dependency_down', 'cpu_throttled'],
  };
}

export const configMissing: Rule = {
  code: 'config_missing',
  platforms: ['kubernetes', 'server'],
  applies: (f) => f.kind === 'pod' || f.kind === 'workload' || isUnit(f.kind),
  match: (ev) => (ev.platform === 'server' ? unit(ev) : kube(ev)),
  explains: ['self', 'events'],
};
