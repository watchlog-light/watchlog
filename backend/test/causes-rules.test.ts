// SPDX-License-Identifier: AGPL-3.0-only
// The rules on the object itself (v0.4 slice 2, ADR-150 #2–#6 and #12), from evidence captured
// on the kind and Docker e2e demos (deploy/test/causes-e2e.sh), each with the cases that must
// not match: an OOM without a limit, an exit 0, a Docker stop, a change after the symptom,
// image_pull and unschedulable never on Docker, a CronJob whose last run succeeded.
import { HEADLINES } from '@watchlog/cause-words';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  increase,
  interval,
  memoryTrend,
  runsOf,
  type Point,
} from '../src/modules/causes/counts.js';
import type { EvMarker, Evidence } from '../src/modules/causes/evidence.js';
import { rank } from '../src/modules/causes/rank.js';
import { RULES, runRules } from '../src/modules/causes/rules.js';
import { badChange } from '../src/modules/causes/rules/bad-change.js';
import { crashExit } from '../src/modules/causes/rules/crash-exit.js';
import { imagePull, pullClass } from '../src/modules/causes/rules/image-pull.js';
import { jobFailed } from '../src/modules/causes/rules/job-failed.js';
import { oomLimit } from '../src/modules/causes/rules/oom-limit.js';
import { nodeOrHost } from '../src/modules/causes/rules/node-or-host.js';
import {
  mainReason,
  schedulingReasons,
  unschedulable,
} from '../src/modules/causes/rules/unschedulable.js';
import type { Candidate } from '../src/modules/causes/types.js';
import { evidence, type FixtureName } from './support/causes.js';

const MiB48 = 48 * 2 ** 20;

/** The top cause of a snapshot, as GET /causes ranks it. */
function top(ev: Evidence) {
  const r = rank(runRules(ev), ev.symptomAt, ev.window.from);
  return { state: r.state, cause: r.causes[0], candidate: r.kept[0]?.candidate };
}

const codes = (c: Candidate | undefined) => c?.chain.map((s) => s.code);

describe('the scenarios: the top cause on each platform', () => {
  it.each<[FixtureName, string, string]>([
    ['kube-workload-oom', 'oom_limit', 'oom_limit_restarts'],
    ['kube-pod-oom', 'oom_limit', 'oom_limit_last'],
    ['docker-service-oom', 'oom_limit', 'oom_limit'],
    ['docker-container-oom', 'oom_limit', 'oom_limit'],
    ['kube-workload-crash', 'crash_exit', 'crash_exit_every'],
    ['kube-workload-crashloop', 'crash_exit', 'crash_exit'],
    ['docker-container-crash', 'crash_exit', 'crash_exit_every'],
    ['docker-compose-crashloop', 'crash_exit', 'crash_exit'],
    ['kube-workload-image-pull', 'image_pull', 'image_pull_change'],
    ['docker-container-bad-recreate', 'bad_change', 'bad_change_crash'],
    ['kube-workload-unschedulable', 'unschedulable', 'unschedulable_cpu'],
    ['kube-cronjob-failed', 'job_failed', 'job_failed_exit'],
  ])('%s: %s, likely (%s)', (fixture, rule, headline) => {
    const t = top(evidence(fixture));
    expect(t.state).toBe('likely');
    expect(t.cause).toMatchObject({ rule, strength: 'likely' });
    expect(t.candidate!.headline.code).toBe(headline);
    expect(t.candidate!.complete).toBe(true);
  });

  it('healthy objects have no cause', () => {
    expect(runRules(evidence('kube-workload-healthy'))).toEqual([]);
    // web was stopped by Compose once (Died, exit 137) and runs again: a stop, not a crash.
    expect(runRules(evidence('docker-compose-healthy'))).toEqual([]);
  });

  it('every code a rule sends has its words (en.json, the headlines in cause-words)', () => {
    const en = JSON.parse(
      readFileSync(new URL('../../web/src/i18n/en.json', import.meta.url), 'utf8'),
    ) as { causes: Record<string, Record<string, unknown>> };
    const all: FixtureName[] = [
      'kube-workload-oom',
      'kube-pod-oom',
      'docker-service-oom',
      'kube-workload-crash',
      'kube-workload-crashloop',
      'docker-container-crash',
      'kube-workload-image-pull',
      'docker-container-bad-recreate',
      'kube-workload-unschedulable',
      'kube-cronjob-failed',
    ];
    for (const f of all)
      for (const c of runRules(evidence(f))) {
        expect(en.causes.cause![c.code], `cause ${c.code}`).toBeTypeOf('string');
        // The headlines live in @watchlog/cause-words, which the dashboard merges (ADR-157).
        expect(HEADLINES[c.headline.code], `headline ${c.headline.code}`).toBeTypeOf('string');
        for (const s of c.chain)
          expect(en.causes.step![s.code], `step ${s.code}`).toBeTypeOf('string');
      }
  });
});

describe('oom_limit', () => {
  it('Kubernetes: the limit, the restarts in the counted hour, and the climb to the limit', () => {
    const m = oomLimit.match(evidence('kube-workload-oom'))!;
    expect(m.headline).toEqual({
      code: 'oom_limit_restarts',
      facts: { name: 'hog', limitBytes: MiB48, n: 7 },
    });
    expect(m.chain[0]).toMatchObject({
      // The pod names its workload, for the Problems list (ADR-286).
      object: { kind: 'pod', name: 'hog-76cf876d44-dn2jz', workload: 'hog' },
      code: 'oom_killed_restarts',
      facts: { container: 'hog', limitBytes: MiB48, n: 7 },
      next: 'because',
    });
    // The hog grows 1 MiB/s to its 48 MiB limit: about a minute after each start.
    expect(m.chain[1]).toMatchObject({ source: 'metrics', code: 'memory_climbs' });
    expect(m.chain[1]!.facts.minutes).toBe(1);
    expect(m.chain[1]!.facts.perMinuteBytes).toBeGreaterThan(40 * 2 ** 20);
    expect(m.chain[1]!.facts.perMinuteBytes).toBeLessThan(70 * 2 ** 20);
  });

  it('Docker: kills counted from the oom events in the hour, not Docker’s total', () => {
    const ev = evidence('docker-service-oom');
    const m = oomLimit.match(ev)!;
    // The OOMKilled event's count (56) reaches back before the window; the counter's increase
    // over the hour is 45.
    expect(ev.events.find((e) => e.reason === 'OOMKilled')!.count).toBe(56);
    expect(m.headline).toEqual({
      code: 'oom_limit',
      facts: { name: 'hog', limitBytes: MiB48, n: 45 },
    });
    expect(codes(m as Candidate)).toEqual(['oom_killed_kills', 'memory_climbs']);
  });

  it('without the metrics: the termination reason alone (kind reports no finishedAt)', () => {
    const m = oomLimit.match(evidence('kube-pod-oom'))!;
    expect(m.chain).toHaveLength(1);
    expect(m.chain[0]!.code).toBe('oom_killed');
  });

  it('not at the limit: no memory limit (the node or host ran out) is no match', () => {
    expect(
      oomLimit.match(
        evidence('kube-workload-oom', (ev) => {
          for (const p of ev.pods) {
            p.memoryLimitBytes = null;
            for (const c of p.containers ?? []) c.memoryLimitBytes = null;
          }
        }),
      ),
    ).toBeNull();
    expect(
      oomLimit.match(
        evidence('docker-service-oom', (ev) => {
          ev.containers[0]!.memoryLimitBytes = null;
        }),
      ),
    ).toBeNull();
  });

  it('under node memory pressure, or on a nearly full host, the chain is partial', () => {
    const k = oomLimit.match(
      evidence('kube-workload-oom', (ev) => {
        ev.nodes[0]!.conditions.push({
          type: 'MemoryPressure',
          status: 'True',
          reason: null,
          since: null,
          bad: true,
        });
      }),
    )!;
    expect(k.complete).toBe(false);
    const d = oomLimit.match(
      evidence('docker-service-oom', (ev) => {
        ev.hosts[0]!.memoryUtilization = 0.97;
      }),
    )!;
    expect(d.complete).toBe(false);
  });

  it('Docker keeps oomKilled on a container that runs again: alone, it is no kill', () => {
    const ev = evidence('docker-compose-healthy', (e) => {
      e.containers[0]!.oomKilled = true;
      e.containers[0]!.state = 'running';
    });
    expect(oomLimit.match(ev)).toBeNull();
  });
});

describe('crash_exit', () => {
  it('Kubernetes: restarts with back-off because its container exits with code 3', () => {
    const m = crashExit.match(evidence('kube-workload-crash'))!;
    expect(m.chain.map((s) => [s.code, s.next])).toEqual([
      ['restarts_backoff', 'because'],
      ['exit_code_every', null],
    ]);
    expect(m.chain[1]!.facts).toMatchObject({ container: 'crasher', exitCode: 3, reason: 'Error' });
    expect(m.headline).toMatchObject({ code: 'crash_exit_every', facts: { exitCode: 3, n: 8 } });
  });

  it('Docker: restarted by its policy because it exits with code 3', () => {
    const m = crashExit.match(evidence('docker-container-crash'))!;
    expect(codes(m as Candidate)).toEqual(['restarts_policy', 'exit_code_docker_every']);
    expect(m.chain[1]!.facts.exitCode).toBe(3);
  });

  it('Kubernetes: reason Unknown (exit 255, the node or runtime restarted it) is no crash', () => {
    // Measured on kind after the VM rebooted: every pod's last termination was Unknown/255.
    const k = evidence('kube-workload-crash', (ev) => {
      for (const p of ev.pods) {
        p.failing = null;
        p.lastTermination = {
          container: 'crasher',
          reason: 'Unknown',
          exitCode: 255,
          finishedAt: ev.window.to,
        };
        for (const c of p.containers ?? []) {
          c.state = 'running';
          c.reason = null;
          c.lastTermination = { reason: 'Unknown', exitCode: 255, finishedAt: ev.window.to };
        }
      }
    });
    expect(crashExit.match(k)).toBeNull();
  });

  it('Kubernetes: one exit of a pod that runs again and isn’t failing is a lead, not proof', () => {
    const k = evidence('kube-workload-crash', (ev) => {
      for (const p of ev.pods) {
        p.failing = null;
        p.restarts = 1;
        for (const c of p.containers ?? []) {
          c.state = 'running';
          c.reason = null;
        }
      }
      ev.metrics!.restarts = Object.fromEntries(
        ev.pods.map((p) => [`${p.namespace}/${p.name}`, { n: 1, first: 0, last: 0 }]),
      );
    });
    const m = crashExit.match(k)!;
    expect(m).not.toBeNull();
    expect(m.complete).toBe(false);
  });

  it('exit 0 is no crash, on either platform', () => {
    const k = evidence('kube-workload-crash', (ev) => {
      for (const p of ev.pods) {
        p.lastTermination = {
          container: 'crasher',
          reason: 'Completed',
          exitCode: 0,
          finishedAt: null,
        };
        for (const c of p.containers ?? []) {
          c.state = 'running';
          c.reason = null;
          c.lastTermination = { reason: 'Completed', exitCode: 0, finishedAt: null };
        }
      }
    });
    expect(crashExit.match(k)).toBeNull();
    const d = evidence('docker-container-crash', (ev) => {
      ev.events = ev.events.filter((e) => e.reason !== 'Died');
      ev.containers[0]!.exitCode = 0;
    });
    expect(crashExit.match(d)).toBeNull();
  });

  it('an OOM kill is oom_limit’s, not a crash', () => {
    expect(crashExit.match(evidence('kube-workload-oom'))).toBeNull();
    expect(crashExit.match(evidence('docker-service-oom'))).toBeNull();
  });

  it('one exit and no restart is no cause: "exited with code 2" is the problem’s own fact (ADR-159)', () => {
    const ev = evidence('docker-container-crash', (e) => {
      const c = e.containers[0]!;
      c.state = 'exited';
      c.exitCode = 2;
      c.finishedAt = e.window.to;
      e.metrics!.restarts = {};
    });
    expect(crashExit.match(ev)).toBeNull();
    const k = evidence('kube-workload-crash', (e) => {
      for (const p of e.pods) p.failing = null;
      e.metrics!.restarts = {};
    });
    expect(crashExit.match(k)).toBeNull();
  });

  it('a stopped container’s own exit code wins over an aggregated Died event’s (ADR-159)', () => {
    const ev = evidence('docker-container-crash', (e) => {
      const c = e.containers[0]!;
      c.state = 'exited';
      c.exitCode = 1;
      c.finishedAt = e.window.to;
    });
    expect(ev.events.some((x) => x.reason === 'Died' && !x.message.includes('code 1'))).toBe(true);
    expect(crashExit.match(ev)!.facts.exitCode).toBe(1);
  });

  it('a container its host’s reboot stopped is node_or_host’s, not a crash (ADR-159)', () => {
    const ev = evidence('docker-container-crash', (e) => {
      const c = e.containers[0]!;
      c.state = 'exited';
      c.exitCode = 255;
      c.finishedAt = '2026-11-11T08:50:37Z';
      c.stoppedWith = { how: 'host', at: '2026-11-11T08:50:31.000Z' };
    });
    expect(crashExit.match(ev)).toBeNull();
    const m = nodeOrHost.match(ev)!;
    expect(m).toMatchObject({
      complete: true,
      headline: {
        code: 'node_or_host_host_restarted',
        facts: { host: 'docker-01', at: '2026-11-11T08:50:31.000Z' },
      },
    });
    expect(m.chain.map((x) => x.code)).toEqual(['stopped_with_host', 'host_rebooted']);
    ev.containers[0]!.stoppedWith = { how: 'docker', at: '2026-11-11T10:00:01.000Z' };
    expect(nodeOrHost.match(ev)!.headline.code).toBe('node_or_host_docker_restarted');
    // Someone stopped it (docker stop, ADR-321): no host's doing, and no crash either.
    ev.containers[0]!.stoppedWith = { how: 'stop', at: '2026-11-11T10:00:01.000Z' };
    expect(nodeOrHost.match(ev)).toBeNull();
    expect(crashExit.match(ev)).toBeNull();
  });

  it('a pod its node’s reboot restarted (Unknown, 255, at the Rebooted event) reads so on kind', () => {
    const ev = evidence('kube-workload-crash', (e) => {
      const p = e.pods[0]!;
      p.failing = null;
      p.lastTermination = {
        container: 'crasher',
        reason: 'Unknown',
        exitCode: 255,
        finishedAt: '2026-11-11T08:50:40Z',
      };
      p.containers = undefined;
      e.metrics!.restarts = { [`${p.namespace}/${p.name}`]: { n: 1, first: 0, last: 0 } };
      const node = e.nodes.find((n) => n.name === p.node) ?? e.nodes[0]!;
      p.node = node.name;
      node.events = [
        {
          ...(e.events[0] ?? ({} as never)),
          involvedKind: 'Node',
          involvedName: node.name,
          reason: 'Rebooted',
          message: `Node ${node.name} has been rebooted, boot id: 6d7f9a9d`,
          lastSeen: '2026-11-11T08:50:47Z',
        },
      ];
      // The crash loop the reboot seemed to be began with it.
      e.symptomAt = '2026-11-11T08:51:10Z';
    });
    expect(crashExit.match(ev)).toBeNull();
    const m = nodeOrHost.match(ev)!;
    expect(m).toMatchObject({
      complete: true,
      headline: { code: 'node_or_host_node_restarted', facts: { at: '2026-11-11T08:50:47Z' } },
    });
    expect(m.chain.map((x) => x.code)).toEqual(['restarted_by_node', 'node_rebooted']);
    // Not under another symptom: a throttling alert, or the far end of a slow edge.
    expect(
      nodeOrHost.match({
        ...ev,
        alert: { rule: { id: 'r', key: 'k8s.container.throttling', name: 'x' } } as never,
      }),
    ).toBeNull();
    expect(nodeOrHost.match({ ...ev, via: {} as never })).toBeNull();
    // A symptom an hour after the reboot: the reboot's restart doesn't explain it.
    expect(nodeOrHost.match({ ...ev, symptomAt: '2026-11-11T09:50:00Z' })).toBeNull();
    expect(nodeOrHost.match({ ...ev, symptomAt: null })).toBeNull();
  });

  it('a container stopped by a signal (docker stop) is no crash', () => {
    const ev = evidence('docker-container-crash', (e) => {
      const c = e.containers[0]!;
      c.state = 'exited';
      c.exitCode = 143;
      c.finishedAt = e.window.to;
      e.events = [];
      e.metrics!.restarts = {};
    });
    expect(crashExit.match(ev)).toBeNull();
  });
});

/** A rollout of crasher a minute before its pod was created, with the image it brought. */
const rollout = (ev: Evidence, at: string): EvMarker[] => [
  {
    kind: 'rollout',
    target: 'Deployment/causes-e2e/crasher',
    namespace: 'causes-e2e',
    details: { from: '3', to: '4' },
    ts: at,
  },
  {
    kind: 'image',
    target: 'Deployment/causes-e2e/crasher',
    namespace: 'causes-e2e',
    details: { from: ['crasher=busybox:1.36'], to: ['crasher=busybox:1.37'] },
    ts: at,
  },
  ...ev.changes,
];

describe('bad_change', () => {
  it('Docker: re-created with a new image, then exits with code 1; crash_exit is a step of it', () => {
    const ev = evidence('docker-container-bad-recreate');
    const m = badChange.match(ev)!;
    expect(m.chain.map((s) => [s.code, s.facts, s.next])).toEqual([
      ['new_container_crash', { exitCode: 1 }, 'after'],
      ['changed_image', { from: 'busybox:latest', to: 'busybox:1.36' }, null],
    ]);
    expect(m.since).toBe('2026-11-10T17:51:17.790Z');
    expect(runRules(ev).map((c) => c.rule)).toEqual(['bad_change']);
  });

  it('Kubernetes: a rollout before the new pod, which crashes', () => {
    const ev = evidence('kube-workload-crash', (e) => {
      e.changes = rollout(e, '2026-11-10T17:33:00.000Z');
      e.symptomAt = '2026-11-10T17:35:00.000Z';
    });
    const t = top(ev);
    expect(t.cause).toMatchObject({ rule: 'bad_change', strength: 'likely' });
    expect(t.candidate!.chain.map((s) => s.code)).toEqual(['new_version_crash', 'changed_image']);
    expect(t.candidate!.chain[1]!.facts).toEqual({ from: 'busybox:1.36', to: 'busybox:1.37' });
    expect(t.candidate!.headline).toMatchObject({
      code: 'bad_change_crash',
      facts: { exitCode: 3 },
    });
  });

  it('a change after the symptom is no bad_change', () => {
    const k = evidence('kube-workload-crash', (e) => {
      e.changes = rollout(e, '2026-11-10T17:33:00.000Z');
      e.symptomAt = '2026-11-10T17:20:00.000Z';
    });
    expect(badChange.match(k)).toBeNull();
    const d = evidence('docker-container-bad-recreate', (e) => {
      e.symptomAt = '2026-11-10T17:40:00.000Z';
    });
    expect(badChange.match(d)).toBeNull();
    expect(top(d).cause?.rule).toBe('crash_exit');
  });

  it('a pod created long after the rollout (a scale-up) was not brought by it', () => {
    const ev = evidence('kube-workload-crash', (e) => {
      e.changes = rollout(e, '2026-11-10T17:00:00.000Z');
    });
    expect(badChange.match(ev)).toBeNull();
  });

  it('a new version that cannot pull its image is image_pull’s (it names the change)', () => {
    expect(badChange.match(evidence('kube-workload-image-pull'))).toBeNull();
  });
});

describe('image_pull', () => {
  it('the image, what the registry said, and the change that set it', () => {
    const m = imagePull.match(evidence('kube-workload-image-pull'))!;
    expect(m.chain.map((s) => [s.code, s.facts, s.next])).toEqual([
      ['pull_not_found', { image: 'busybox:0.0-causes-e2e-missing' }, 'after'],
      ['changed_image', { from: 'busybox:1.37', to: 'busybox:0.0-causes-e2e-missing' }, null],
    ]);
    expect(m.explains).toContain('changes');
    expect(m.since).toBe(m.chain[1]!.at);
  });

  it('without a change of that image: the pull failure alone', () => {
    const m = imagePull.match(
      evidence('kube-workload-image-pull', (e) => {
        e.changes = [];
      }),
    )!;
    expect(m.headline.code).toBe('image_pull');
    expect(m.chain).toHaveLength(1);
  });

  it('reads what the registry said', () => {
    expect(pullClass('ErrImagePull', 'rpc error: code = NotFound desc = failed to resolve')).toBe(
      'pull_not_found',
    );
    expect(pullClass('ErrImagePull', '401 Unauthorized')).toBe('pull_denied');
    expect(pullClass('ErrImagePull', 'dial tcp: lookup reg.example: no such host')).toBe(
      'pull_unreachable',
    );
    expect(pullClass('InvalidImageName', null)).toBe('pull_invalid');
    expect(pullClass('ImagePullBackOff', null)).toBe('pull_failed');
  });

  it('Kubernetes only (ADR-149): never on a Docker fleet', () => {
    expect(imagePull.platforms).toEqual(['kubernetes']);
    expect(unschedulable.platforms).toEqual(['kubernetes']);
    // A server's job is a systemd timer's service (ADR-225, ADR-337).
    expect(jobFailed.platforms).toEqual(['kubernetes', 'server']);
    for (const f of [
      'docker-container-bad-recreate',
      'docker-container-crash',
      'docker-service-oom',
    ] as const)
      expect(runRules(evidence(f)).map((c) => c.rule)).not.toContain('image_pull');
  });
});

describe('unschedulable', () => {
  it('Pending because it requests more CPU than any node has free', () => {
    const m = unschedulable.match(evidence('kube-workload-unschedulable'))!;
    expect(m.chain.map((s) => [s.code, s.facts])).toEqual([
      ['pending_unscheduled', {}],
      ['scheduling_cpu', { n: 2, nodes: 3, requestCores: 64 }],
    ]);
  });

  it('reads the scheduler’s message, old and new forms', () => {
    const s = schedulingReasons(
      '0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 Insufficient cpu. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.',
    );
    expect(s.nodes).toBe(3);
    expect(s.reasons).toEqual([
      { reason: 'taint', n: 1, detail: null },
      { reason: 'cpu', n: 2, detail: null },
    ]);
    expect(
      schedulingReasons(
        "0/3 nodes are available: 1 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }, 2 node(s) didn't match Pod's node affinity/selector.",
      ).reasons.map((r) => [r.reason, r.n, r.detail]),
    ).toEqual([
      ['taint', 1, 'node-role.kubernetes.io/control-plane: '],
      ['selector', 2, null],
    ]);
    expect(
      mainReason(schedulingReasons('0/3 nodes are available: 3 Insufficient nvidia.com/gpu.')),
    ).toEqual({ reason: 'resource', n: 3, detail: 'nvidia.com/gpu' });
    expect(
      mainReason(
        schedulingReasons('0/2 nodes are available: 2 node(s) had volume node affinity conflict.'),
      ),
    ).toMatchObject({ reason: 'other' });
  });

  it('a cordoned node is where it starts (node_or_host, slice 4): a partial chain', () => {
    const m = unschedulable.match(
      evidence('kube-workload-unschedulable', (e) => {
        e.events[0]!.message =
          "0/3 nodes are available: 1 node(s) didn't match Pod's node affinity/selector, 1 node(s) had untolerated taint(s), 1 node(s) were unschedulable. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.";
      }),
    )!;
    expect(m.complete).toBe(false);
    expect(m.chain[1]).toMatchObject({ code: 'scheduling_cordoned', facts: { n: 1, nodes: 3 } });
  });

  it('a scheduled pod, or a FailedScheduling before the window, is no match', () => {
    expect(unschedulable.match(evidence('kube-workload-healthy'))).toBeNull();
    expect(
      unschedulable.match(
        evidence('kube-workload-unschedulable', (e) => {
          e.events[0]!.lastSeen = '2026-11-10T10:00:00.000Z';
        }),
      ),
    ).toBeNull();
  });
});

describe('job_failed', () => {
  it('a CronJob run that reached its backoff limit, and how its pods exited', () => {
    const m = jobFailed.match(evidence('kube-cronjob-failed'))!;
    expect(m.chain.map((s) => [s.code, s.facts])).toEqual([
      ['job_backoff_limit', { job: 'report-e2e-1794332238' }],
      ['job_pod_exit', { exitCode: 2, reason: 'Error', n: 2 }],
    ]);
    expect(m.covers).toEqual(['crash_exit', 'oom_limit']);
  });

  // ADR-337: runs killed at the memory limit, under an alert weeks older than any run kept.
  const killed = (e: Evidence) => {
    for (const p of e.pods) {
      p.memoryLimitBytes = 67108864;
      p.lastTermination = { reason: 'OOMKilled', exitCode: 137, finishedAt: null };
      for (const c of p.containers ?? []) {
        c.memoryLimitBytes = 67108864;
        if (c.state === 'terminated') Object.assign(c, { reason: 'OOMKilled', exitCode: 137 });
        if (c.lastTermination) Object.assign(c.lastTermination, p.lastTermination);
      }
    }
  };
  const old = (e: Evidence) => {
    killed(e);
    e.symptomAt = new Date(Date.parse(e.window.to) - 19 * 86_400_000).toISOString();
    e.window.from = new Date(Date.parse(e.symptomAt) - 3_600_000).toISOString();
  };
  const strengthOf = (e: Evidence) => {
    const m = jobFailed.match(e)!;
    const c = { ...m, rule: 'job_failed' as const, hops: 0, explains: ['self' as const] };
    return rank([c as Candidate], e.symptomAt, e.window.from).state;
  };

  it('runs killed at their memory limit say so, and are likely under an older alert', () => {
    const e = evidence('kube-cronjob-failed', old);
    const m = jobFailed.match(e)!;
    expect(m.headline).toMatchObject({ code: 'job_failed_oom', facts: { limitBytes: 67108864 } });
    expect(m.chain.map((s) => s.code)).toEqual(['job_backoff_limit', 'oom_killed']);
    expect(strengthOf(e)).toBe('likely');
  });

  it('near misses: a change since the alert, a run that failed another way, a node short of memory', () => {
    const changed = evidence('kube-cronjob-failed', old);
    changed.changes = [
      {
        kind: 'image',
        target: changed.ownTargets.find((t) => t.startsWith('CronJob/'))!,
        namespace: 'x',
        details: { from: 'a:1', to: 'a:2' },
        ts: new Date(Date.parse(changed.symptomAt!) + 86_400_000).toISOString(),
      },
    ];
    expect(strengthOf(changed)).toBe('possible');
    const cut = evidence('kube-cronjob-failed', old);
    cut.changesCut = true;
    expect(strengthOf(cut)).toBe('possible');
    const other = evidence('kube-cronjob-failed', old);
    const p = other.pods.at(-1)!;
    p.lastTermination = { reason: 'Error', exitCode: 2, finishedAt: null };
    for (const c of p.containers ?? []) {
      if (c.state === 'terminated') Object.assign(c, { reason: 'Error', exitCode: 2 });
      if (c.lastTermination) Object.assign(c.lastTermination, p.lastTermination);
    }
    expect(strengthOf(other)).toBe('possible');
  });

  it('a CronJob whose last run succeeded, or a Deployment, is no match', () => {
    expect(
      jobFailed.match(
        evidence('kube-cronjob-failed', (e) => {
          e.workload!.lastRun = { result: 'succeeded', at: e.window.to };
        }),
      ),
    ).toBeNull();
    expect(jobFailed.match(evidence('kube-workload-crash'))).toBeNull();
  });
});

describe('the catalog', () => {
  it('has the object rules (slice 2), those under it (slice 4) and those across the map (slice 3), Docker forms where ADR-149 has them', () => {
    expect(RULES.map((r) => [r.code, r.platforms.join('+')])).toEqual([
      ['bad_change', 'kubernetes+server'],
      ['oom_limit', 'kubernetes+server'],
      ['crash_exit', 'kubernetes+server'],
      ['image_pull', 'kubernetes'],
      ['unschedulable', 'kubernetes'],
      ['job_failed', 'kubernetes+server'],
      ['node_or_host', 'kubernetes+server'],
      ['cpu_throttled', 'kubernetes+server'],
      // 1.28 (ADR-337): a server has no claims, quotas, admission or autoscalers.
      ['config_missing', 'kubernetes+server'],
      ['volume_pending', 'kubernetes'],
      ['volume_mount', 'kubernetes+server'],
      ['start_command', 'kubernetes+server'],
      ['start_identity', 'kubernetes+server'],
      ['start_timeout', 'kubernetes+server'],
      ['quota_exceeded', 'kubernetes'],
      ['admission_denied', 'kubernetes'],
      ['volume_full', 'kubernetes+server'],
      ['signal_crash', 'kubernetes+server'],
      ['liveness_killed', 'kubernetes+server'],
      ['readiness_failing', 'kubernetes+server'],
      ['dns_failing', 'kubernetes+server'],
      ['hpa_at_max', 'kubernetes'],
      ['traffic_surge', 'kubernetes+server'],
      // 1.29 (ADR-338): what its last log lines said.
      ['port_in_use', 'kubernetes+server'],
      ['permission_denied', 'kubernetes+server'],
      ['auth_failed', 'kubernetes+server'],
      ['schema_missing', 'kubernetes+server'],
      ['file_missing', 'kubernetes+server'],
      ['env_missing', 'kubernetes+server'],
      ['config_invalid', 'kubernetes+server'],
      ['tls_error', 'kubernetes+server'],
      ['fd_exhausted', 'kubernetes+server'],
      ['heap_exhausted', 'kubernetes+server'],
      ['connect_timeout', 'kubernetes+server'],
      // 1.30 (ADR-339): what the machine under it has run out of or waits for.
      ['inodes_full', 'kubernetes+server'],
      ['disk_read_only', 'kubernetes+server'],
      ['conntrack_full', 'server'],
      ['accept_queue_full', 'kubernetes+server'],
      ['clock_wrong', 'kubernetes+server'],
      ['disk_slow', 'kubernetes+server'],
      ['fd_limit_near', 'kubernetes+server'],
      ['memory_thrash', 'kubernetes+server'],
      // 0.16 (ADR-233): the network under it, from the network module's events.
      ['network_port', 'kubernetes+server'],
      ['dependency_down', 'kubernetes+server'],
      ['certificate_bad', 'kubernetes+server'],
      ['connection_refused', 'kubernetes+server'],
      ['dns_nxdomain', 'kubernetes+server'],
      ['application_finding', 'kubernetes+server'],
      ['packet_loss', 'kubernetes+server'],
    ]);
  });
});

describe('counts', () => {
  it('says when the newest spell began, once there was an earlier one', () => {
    const at = (...min: number[]) =>
      increase([0, ...min].map((m, i) => [m * 60, i] as [number, number])).spell;
    expect(at(5, 10, 40, 44, 49)).toBe(40 * 60);
    // A back-off of 5 minutes, and a pause of 14, are one spell.
    expect(at(5, 10, 24, 38)).toBeUndefined();
  });
  it('a counter’s increase: rises, resets, and a series born inside the range', () => {
    expect(
      increase([
        [0, 3],
        [15, 4],
        [30, 4],
        [45, 0],
        [60, 2],
        [75, null],
        [90, 3],
      ]),
    ).toEqual({ n: 4, first: 15, last: 90, before: 15 });
    // A pod created at 100: its first value is in the range.
    expect(
      increase(
        [
          [105, 2],
          [120, 3],
        ],
        100,
      ),
    ).toEqual({ n: 3, first: 105, last: 120 });
    // Created long before the range (fx-crashloop, measured 2026-11-11: 405 restarts
    // before the hour, 125 in it, then the host rebooted and the counter began again at 3,
    // up to 23): the first point is the baseline, not restarts in the hour.
    const created = 1_000;
    const hour = Array.from({ length: 126 }, (_, i) => [7200 + i * 15, 405 + i] as Point);
    const after = Array.from({ length: 21 }, (_, i) => [9200 + i * 15, 3 + i] as Point);
    expect(increase([...hour, ...after], created, 15)).toMatchObject({
      n: 125 + 3 + 20,
      first: 7215,
      last: 9500,
    });
    // The first points are an earlier container's of the same name: the baseline.
    expect(
      increase(
        [
          [0, 18],
          [600, 0],
          [615, 1],
        ],
        600,
      ).n,
    ).toBe(1);
  });

  it('the climb to the limit only when two runs or more show it', () => {
    const run = (start: number) =>
      [0, 15, 30, 45].map((s, i) => [start + s, (2 + i * 14) * 2 ** 20] as [number, number]);
    const pts = [...run(0), ...run(60), ...run(120)];
    expect(runsOf(pts, 15)).toHaveLength(3);
    const t = memoryTrend(pts, MiB48, 15)!;
    expect(t.runs).toBe(2);
    expect(t.minutes).toBe(1);
    expect(Math.round(t.perMinute / 2 ** 20)).toBe(56);
    // One run is one data point, not a pattern; flat memory never reaches the limit.
    expect(memoryTrend(run(0).concat([[60, 2 * 2 ** 20]]), MiB48, 15)).toBeNull();
    expect(
      memoryTrend(
        [
          [0, 1e6],
          [15, 1e6],
          [30, 1e6],
        ],
        MiB48,
        15,
      ),
    ).toBeNull();
  });

  it('"about every" needs three restarts', () => {
    expect(interval({ n: 3, first: 0, last: 240 })).toBe(120);
    expect(interval({ n: 2, first: 0, last: 240 })).toBeNull();
    expect(interval(null)).toBeNull();
  });
});
