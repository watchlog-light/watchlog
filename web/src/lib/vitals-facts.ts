// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' "Healthy" card and hover line: two or three facts about a healthy thing, read from the
// endpoint its own page already calls (at most two requests per thing). Nothing is computed that
// the API doesn't return; a thing without such data says its state and, when known, since when.
import type {
  ApplicationDetail,
  ApplicationMetrics,
  CertificateDetail,
  DockerContainerList,
  KubeNodeDetail,
  KubeWorkloadList,
  ScheduledJobDetail,
  ServerDetail,
  ServerWorkloadDetail,
} from '@watchlog/api-types';
import { api } from '@/api/client';
import type { Subject } from '@/lib/all-clusters-board';
import { duration } from '@/lib/certs-jobs';
import { formatWhen } from '@/lib/format';
import { formatCores } from '@/lib/resources';
import { formatBytes, formatDuration, formatValue, type Unit } from '@/lib/units';

export interface ThingFact {
  label: string;
  value: string;
}

export interface ThingFacts {
  /** At most three, in the order the card shows them. */
  facts: ThingFact[];
  /** The thing's state in the product's words ("Ready", "Reporting", "Healthy"). */
  state: string;
  /** Since when it has been in that state (ISO 8601), only when the API says. */
  since: string | null;
  /** One short line for a hover tooltip, already translated. */
  summary: string;
}

export type Translate = (key: string, values?: Record<string, unknown>, plural?: number) => string;

const TTL_MS = 60_000;
const MAX_ENTRIES = 50;
const DAY = 86_400;

/** The network device page's answer, only the fields read here (its types live in ee/). */
interface DeviceDetail {
  device: { status: string; uptimeS: number | null; polledAt: string | null };
  kind: { ap?: { clients: number } | null } | null;
}

/** One key per thing: its cluster, kind, place and name (or id). */
export function thingKey(s: Subject): string {
  return [s.cluster.id, s.kind, s.namespace ?? '', s.type ?? '', s.id ?? s.name].join('|');
}

const cache = new Map<string, { at: number; facts: ThingFacts }>();
const inflight = new Map<string, Promise<ThingFacts>>();

/** The facts already loaded in the last minute, so a hover shows them at once. */
export function cachedFacts(s: Subject, now = Date.now()): ThingFacts | undefined {
  const hit = cache.get(thingKey(s));
  return hit && now - hit.at < TTL_MS ? hit.facts : undefined;
}

/** For tests: forget every cached answer. */
export function clearFactsCache(): void {
  cache.clear();
  inflight.clear();
}

/** The thing's facts: cached for a minute, one request at a time per thing; never throws. */
export function loadFacts(s: Subject, t: Translate): Promise<ThingFacts> {
  const hit = cachedFacts(s);
  if (hit) return Promise.resolve(hit);
  const key = thingKey(s);
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = read(s, t)
    .then((facts) => {
      cache.delete(key);
      cache.set(key, { at: Date.now(), facts });
      // Oldest first in a Map: drop them past the cap.
      while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      return facts;
    })
    // A failure isn't kept: the next click asks again.
    .catch(() => plain(t, healthy(t), null, []))
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** One short line for a hover tooltip: "Last run 08:00, took 41 s · next 09:00". */
export function factsSummary(f: ThingFacts): string {
  return f.summary;
}

// ------------------------------------------------------------------------------ per kind

const healthy = (t: Translate) => t('allClusters.status.healthy');
const iso = (unix: number) => new Date(unix * 1000).toISOString();
const clock = (unix: number) => formatWhen(iso(unix));
const fact = (t: Translate, label: string, value: string): ThingFact => ({
  label: t(`vitals.facts.${label}`),
  value,
});

/** The facts with their tooltip line: the first two facts, or the state and since when. */
function plain(t: Translate, state: string, since: string | null, facts: ThingFact[]): ThingFacts {
  const summary = facts.length
    ? facts
        .slice(0, 2)
        .map((f) => `${f.label} ${f.value}`)
        .join(' · ')
    : since
      ? t('vitals.facts.stateSince', { state, when: formatWhen(since) })
      : state;
  return { facts: facts.slice(0, 3), state, since, summary };
}

const usage = (t: Translate, cpu: number | null, memory: number | null) =>
  fact(
    t,
    'usage',
    t('vitals.facts.usageValue', {
      cpu: formatCores(cpu),
      // Unknown is a dash, never "0 B".
      memory: memory === null ? '–' : formatBytes(memory),
    }),
  );
const restarts = (t: Translate, n: number | null) =>
  fact(t, 'restarts', n === null ? '–' : String(n));
const enc = encodeURIComponent;

async function read(s: Subject, t: Translate): Promise<ThingFacts> {
  const c = `/clusters/${s.cluster.id}`;
  switch (s.kind) {
    case 'node': {
      const { node } = await api<KubeNodeDetail>(`${c}/nodes/${enc(s.name)}`);
      const ready = node.conditions.find((x) => x.type === 'Ready' && x.status === 'True');
      const since = ready?.since ?? null;
      const { cpu, memory } = node;
      const facts: ThingFact[] = [];
      if (cpu.usageCores !== null && cpu.allocatableCores)
        facts.push(
          fact(
            t,
            'cpu',
            t(
              'vitals.facts.ofCores',
              {
                pct: formatValue(cpu.usageCores / cpu.allocatableCores, 'ratio'),
                // Whole cores read "2 cores", not "2.00".
                n: +cpu.allocatableCores.toFixed(2),
              },
              cpu.allocatableCores === 1 ? 1 : 2,
            ),
          ),
        );
      if (memory.usageBytes !== null && memory.allocatableBytes)
        facts.push(
          fact(
            t,
            'memory',
            t('vitals.facts.ofTotal', {
              pct: formatValue(memory.usageBytes / memory.allocatableBytes, 'ratio'),
              total: formatBytes(memory.allocatableBytes),
            }),
          ),
        );
      if (since)
        facts.push(fact(t, 'readyFor', formatDuration((Date.now() - Date.parse(since)) / 1000)));
      return plain(t, node.status, since, facts);
    }
    case 'server': {
      const { server } = await api<ServerDetail>(`${c}/servers/${enc(s.name)}`);
      const state = server.status === 'active' ? t('vitals.facts.reporting') : server.status;
      const boot = server.bootTime;
      const facts: ThingFact[] = [];
      if (server.cpuUtilization !== null)
        facts.push(
          fact(
            t,
            'cpu',
            t(
              'vitals.facts.ofCores',
              { pct: formatValue(server.cpuUtilization, 'ratio'), n: server.cores },
              server.cores === 1 ? 1 : 2,
            ),
          ),
        );
      if (server.memoryUtilization !== null)
        facts.push(
          fact(
            t,
            'memory',
            t('vitals.facts.ofTotal', {
              pct: formatValue(server.memoryUtilization, 'ratio'),
              total: formatBytes(server.memoryBytes ?? 0),
            }),
          ),
        );
      if (boot) facts.push(fact(t, 'up', formatDuration(Date.now() / 1000 - boot)));
      return plain(t, state, boot ? iso(boot) : null, facts);
    }
    case 'workload': {
      const q = new URLSearchParams({ range: String(DAY) });
      if (s.namespace) q.set('namespaces', s.namespace);
      if (s.type) q.set('kind', s.type);
      const { workloads } = await api<KubeWorkloadList>(`${c}/workloads?${q}`);
      const w = workloads.find(
        (x) =>
          x.name === s.name &&
          (!s.namespace || x.namespace === s.namespace) &&
          (!s.type || x.kind === s.type),
      );
      if (!w) return plain(t, healthy(t), null, []);
      return plain(t, healthy(t), null, [
        fact(
          t,
          'replicas',
          t('vitals.facts.replicasValue', { ready: w.ready, desired: w.desired }),
        ),
        restarts(t, w.restartsInRange),
        usage(t, w.cpuCores, w.memoryBytes),
      ]);
    }
    case 'unit':
    case 'group': {
      if (!s.namespace) return plain(t, healthy(t), null, []);
      const id = `${s.kind === 'unit' ? 'service' : 'process'}:${s.name}`;
      const { workload: w } = await api<ServerWorkloadDetail>(
        `${c}/servers/${enc(s.namespace)}/workloads/${enc(id)}`,
      );
      // A service's state is systemd's ("active · running"); a process group's is how many run.
      const first =
        s.kind === 'unit' ? fact(t, 'state', w.state) : fact(t, 'processes', String(w.instances));
      const since = s.kind === 'unit' && w.changedAt ? iso(w.changedAt) : null;
      return plain(t, s.kind === 'unit' ? w.state : healthy(t), since, [
        first,
        restarts(t, w.restarts24h),
        usage(t, w.cpuCores, w.memoryBytes),
      ]);
    }
    case 'container': {
      if (!s.namespace) return plain(t, healthy(t), null, []);
      const { containers } = await api<DockerContainerList>(
        `${c}/docker/containers?host=${enc(s.namespace)}&range=${DAY}`,
      );
      const k = containers.find((x) => x.name === s.name);
      if (!k) return plain(t, healthy(t), null, []);
      return plain(t, k.state, k.startedAt, [
        fact(t, 'state', k.status),
        restarts(t, k.restartsInRange),
        usage(t, k.cpuCores, k.memoryBytes),
      ]);
    }
    case 'application': {
      if (!s.id) return plain(t, healthy(t), null, []);
      const [detail, metrics] = await Promise.all([
        api<ApplicationDetail>(`/applications/${enc(s.id)}`),
        // The key numbers are a nicety: the state still shows without them.
        api<ApplicationMetrics>('/applications/metrics').catch(() => null),
      ]);
      const a = detail.application;
      const state = t(
        a.reason.code === 'no_metrics'
          ? 'applications.health.noMetrics'
          : `applications.health.${a.health}`,
      );
      const facts: ThingFact[] = [];
      if (a.members.total > 0)
        facts.push(
          fact(
            t,
            'state',
            t('vitals.facts.membersValue', { up: a.members.up, total: a.members.total }),
          ),
        );
      for (const m of metrics?.metrics[a.id]?.keyMetrics.slice(0, 2) ?? [])
        facts.push({ label: t(m.labelKey), value: formatValue(m.value, m.unit as Unit) });
      return plain(t, state, null, facts);
    }
    case 'job': {
      if (!s.id) return plain(t, healthy(t), null, []);
      // A fleet's job is per server: its page asks with the server's name.
      const node = s.cluster.kind === 'server' && s.namespace ? `?node=${enc(s.namespace)}` : '';
      const { job, runs } = await api<ScheduledJobDetail>(`${c}/scheduled-jobs/${s.id}${node}`);
      const facts: ThingFact[] = [];
      const last = runs.find((r) => r.result !== 'running' && r.seconds !== null);
      if (last)
        facts.push(
          fact(
            t,
            'lastRun',
            t('vitals.facts.lastRunValue', {
              at: clock(last.startedAt),
              took: duration(last.seconds ?? 0),
            }),
          ),
        );
      if (job.nextAt) facts.push(fact(t, 'nextRun', clock(job.nextAt)));
      const now = Date.now() / 1000;
      const finished = runs.filter((r) => r.result !== 'running');
      const day = finished.filter((r) => r.startedAt >= now - DAY);
      // The answer holds the last runs only: a frequent job's may not reach back a day.
      const oldest = runs.at(-1)?.startedAt ?? now;
      const whole = runs.length < 100 || oldest <= now - DAY;
      const counted = whole ? day : finished;
      if (counted.length) {
        const ok = counted.filter((r) => r.result === 'success').length;
        facts.push({
          label: whole
            ? t('vitals.facts.runs24h')
            : t('vitals.facts.runsLast', { n: counted.length }, counted.length),
          value: t('vitals.facts.runsValue', { ok, n: counted.length }, counted.length),
        });
      }
      const result = plain(t, healthy(t), null, facts);
      if (last && job.nextAt)
        result.summary = t('vitals.facts.jobSummary', {
          at: clock(last.startedAt),
          took: duration(last.seconds ?? 0),
          next: clock(job.nextAt),
        });
      return result;
    }
    case 'certificate': {
      if (!s.id) return plain(t, healthy(t), null, []);
      const node = s.cluster.kind === 'server' && s.namespace ? `?node=${enc(s.namespace)}` : '';
      const { certificate: k } = await api<CertificateDetail>(`${c}/certificates/${s.id}${node}`);
      return plain(t, healthy(t), iso(k.notBefore), [
        fact(t, 'daysLeft', t('vitals.facts.daysValue', { n: k.daysLeft }, k.daysLeft)),
        fact(t, 'issuer', k.issuerOrg || k.issuer),
      ]);
    }
    case 'device': {
      if (!s.id) return plain(t, healthy(t), null, []);
      const d = await api<DeviceDetail>(`/network/devices/${enc(s.id)}`);
      const state = d.device.status === 'ok' ? healthy(t) : d.device.status;
      const up = d.device.uptimeS;
      const polled = d.device.polledAt ? Date.parse(d.device.polledAt) : null;
      const facts: ThingFact[] = [fact(t, 'state', state)];
      const clients = d.kind?.ap?.clients;
      if (typeof clients === 'number') facts.push(fact(t, 'clients', String(clients)));
      if (up !== null) facts.push(fact(t, 'up', formatDuration(up)));
      return plain(
        t,
        state,
        up !== null && polled !== null ? new Date(polled - up * 1000).toISOString() : null,
        facts,
      );
    }
    default:
      return plain(t, healthy(t), null, []);
  }
}
