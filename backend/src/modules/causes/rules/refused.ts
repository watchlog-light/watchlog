// SPDX-License-Identifier: AGPL-3.0-only
// quota_exceeded and admission_denied (ADR-337, Kubernetes only): the cluster refuses to make the
// pods. No pod exists to look at: the controller's FailedCreate event has the API server's answer.
// A server has neither quotas nor admission, so there is no Servers form.
import { shortName } from '../checks.js';
import type { EvEvent, Evidence } from '../evidence.js';
import type { Match, Rule } from '../rules.js';
import type { RuleCode } from '../catalog.js';
import type { Facts, Sentence } from '../types.js';
import { again, changeStep, versionChanges, SAME_MS } from './common.js';
import { REFUSED_MS, still, waitingStep } from './starting.js';

const MAX_SAID = 160;

/** "requests.cpu=2,requests.memory=1Gi" → its first resource and amount. */
const firstOf = (list: string) => {
  const [resource, amount] = list.split(',')[0]!.split('=');
  return { resource: resource!.trim(), amount: (amount ?? '').trim() };
};

export function quotaRefusal(text: string): Sentence | null {
  const over = /exceeded quota: ([^,]+), requested: (\S+), used: (\S+), limited: (\S+)/.exec(text);
  if (over) {
    const asked = firstOf(over[2]!);
    return {
      code: 'quota_exceeded',
      facts: {
        quota: over[1]!,
        resource: asked.resource,
        requested: asked.amount,
        used: firstOf(over[3]!).amount,
        limited: firstOf(over[4]!).amount,
      },
    };
  }
  const unset = /failed quota: ([^:]+): must specify ([^\s;]+)/.exec(text);
  if (unset) return { code: 'quota_unset', facts: { quota: unset[1]!, resource: unset[2]! } };
  const range =
    /((?:maximum|minimum) \S+ usage per (?:Container|Pod) is [^\s,]+), but (?:limit|request) is ([^\s,.\]]+)/.exec(
      text,
    );
  if (range) return { code: 'limit_range', facts: { rule: range[1]!, asked: range[2]! } };
  return null;
}

export function admissionRefusal(text: string): Sentence | null {
  const psa = /violates PodSecurity "([^":]+)(?::[^"]*)?": (.+)$/s.exec(text);
  if (psa)
    return {
      code: 'admission_denied_level',
      facts: { level: psa[1]!, said: psa[2]!.split(/ \(|, /)[0]!.slice(0, MAX_SAID) },
    };
  const policy =
    /ValidatingAdmissionPolicy '([^']+)' with binding '[^']+' denied request: (.*)$/s.exec(text);
  if (policy)
    return {
      code: 'admission_denied_policy',
      facts: { policy: policy[1]!, said: policy[2]!.trim().split('\n')[0]!.slice(0, MAX_SAID) },
    };
  const down = /failed calling webhook "([^"]+)"/.exec(text);
  if (down) return { code: 'admission_webhook_down', facts: { webhook: down[1]! } };
  const denied = /admission webhook "([^"]+)" denied the request:? ?(.*)$/s.exec(text);
  if (denied)
    return {
      code: 'admission_denied_webhook',
      facts: { webhook: denied[1]!, said: denied[2]!.trim().split('\n')[0]!.slice(0, MAX_SAID) },
    };
  return null;
}

const refusal = (rule: RuleCode, read: (text: string) => Sentence | null): Rule => ({
  code: rule,
  platforms: ['kubernetes'],
  applies: (f) => f.kind === 'workload',
  match(ev: Evidence): Match | null {
    const waits = waitingStep(ev);
    if (!waits) return null;
    const refused: EvEvent | undefined = ev.events.find(
      (e) => e.reason === 'FailedCreate' && still(ev, e, REFUSED_MS),
    );
    const m = refused ? read(refused.message) : null;
    if (!refused || !m) return null;
    const facts: Facts = { name: shortName(ev), ...m.facts };
    const change = versionChanges(ev, refused.firstSeen).find(
      (c) => Date.parse(refused.firstSeen) - Date.parse(c.ts) <= 5 * SAME_MS,
    );
    return {
      code: rule,
      facts,
      since: change?.ts ?? refused.firstSeen,
      again: again(ev, refused.lastSeen),
      chain: [
        waits,
        {
          object: waits.object,
          source: 'kubernetes',
          ...m,
          at: null,
          since: refused.firstSeen,
          next: change ? 'after' : null,
        },
        ...(change ? [changeStep(ev, change)] : []),
      ],
      complete: true,
      headline: { code: m.code, facts },
      explains: change ? ['self', 'events', 'changes'] : ['self', 'events'],
    };
  },
  explains: ['self', 'events'],
});

export const quotaExceeded = refusal('quota_exceeded', quotaRefusal);
export const admissionDenied = refusal('admission_denied', admissionRefusal);
