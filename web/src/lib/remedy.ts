// SPDX-License-Identifier: AGPL-3.0-only
// "What to do" on the alert page (ADR-328): at most two steps for a cause that has a scene, each
// with a command filled with the real names, for where the thing runs (Kubernetes, Docker or
// systemd on a server). Pure text: WatchLog only reads, and never runs any of it. A name goes
// into a command only through `sh` or `yaml` below; a role's name, which WatchLog doesn't know,
// is a placeholder that PostgreSQL refuses as it stands.
import type { Causes, CauseScene, ScenePlace } from '@watchlog/api-types';
import type { Line } from './causes';

export interface Command {
  /** causes.fix.tab.<tab>: shown when a step has more than one form. */
  tab: 'kubectl' | 'yaml' | 'docker' | 'compose' | 'systemctl' | 'unit' | 'run' | 'sql';
  code: string;
  /** The part to change or look at, highlighted: "512Mi". */
  mark?: string;
}
export interface RemedyStep {
  id: string;
  title: Line;
  why: Line;
  /** Said over the command, when there is one form of it. */
  head?: Line;
  commands: Command[];
  note?: Line;
}

/** A word as a POSIX shell reads it literally: bare when it is plain, else in single quotes. */
export const sh = (s: string) =>
  /^[A-Za-z0-9_@%+=:,./][A-Za-z0-9_@%+=:,./-]*$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** A YAML scalar that stays a string: bare for a plain name, else in double quotes. */
export const yaml = (s: string) =>
  /^[A-Za-z][A-Za-z0-9_.-]*$/.test(s) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(s)
    ? s
    : JSON.stringify(s);

const MI = 1024 ** 2;
const GI = 1024 ** 3;

/** Twice the limit, rounded up to a whole MiB (a whole GiB when it is one): [amount, 'M' | 'G']. */
export function doubled(limitBytes: number): [number, 'M' | 'G'] {
  const b = limitBytes * 2;
  return b % GI === 0 ? [b / GI, 'G'] : [Math.ceil(b / MI), 'M'];
}

/** What `kubectl set resources` can change; anything else is changed where it is written. */
const SETTABLE = new Set(['Deployment', 'StatefulSet', 'DaemonSet']);

export const placeName = (p: ScenePlace): string =>
  p.runtime === 'kubernetes'
    ? p.name
    : p.runtime === 'docker'
      ? (p.container ?? p.service ?? p.host)
      : (p.unit ?? p.host);

/** The new limit's forms for where the consumer runs; none when it can't be named. */
export function memoryCommands(root: ScenePlace, limitBytes: number): Command[] {
  const [n, unit] = doubled(limitBytes);
  if (root.runtime === 'kubernetes') {
    if (!root.container) return [];
    const mem = `${n}${unit}i`;
    const out: Command[] = [];
    if (SETTABLE.has(root.kind))
      out.push({
        tab: 'kubectl',
        code: `kubectl set resources ${sh(`${root.kind.toLowerCase()}/${root.name}`)} -n ${sh(root.namespace)} \\\n    -c ${sh(root.container)} --limits=memory=${mem}`,
        mark: mem,
      });
    out.push({
      tab: 'yaml',
      code: `containers:\n  - name: ${yaml(root.container)}\n    resources:\n      limits:\n        memory: ${mem}`,
      mark: mem,
    });
    return out;
  }
  if (root.runtime === 'docker') {
    if (!root.container) return [];
    const mem = `${n}${unit.toLowerCase()}`;
    return [
      {
        tab: 'docker',
        // Both together: Docker refuses a memory limit above the memory-and-swap one in place.
        code: `docker update --memory ${mem} --memory-swap ${mem} \\\n    ${sh(root.container)}`,
        mark: mem,
      },
      ...(root.service
        ? [
            {
              tab: 'compose' as const,
              code: `services:\n  ${yaml(root.service)}:\n    mem_limit: ${mem}`,
              mark: mem,
            },
          ]
        : []),
    ];
  }
  if (!root.unit) return [];
  const mem = `${n}${unit}`;
  return [
    {
      tab: 'systemctl',
      code: `sudo systemctl set-property ${sh(root.unit)} \\\n    MemoryMax=${mem}`,
      mark: mem,
    },
    { tab: 'unit', code: `[Service]\nMemoryMax=${mem}`, mark: mem },
  ];
}

/** `rabbitmqctl list_consumers` where the broker runs. */
export function consumersCommand(app: ScenePlace | null, vhost: string | null): string {
  const ctl = `rabbitmqctl list_consumers${vhost && vhost !== '/' ? ` -p ${sh(vhost)}` : ''} \\\n    queue_name ack_required prefetch_count`;
  if (app?.runtime === 'kubernetes')
    return `kubectl exec -n ${sh(app.namespace)} ${sh(`${app.kind.toLowerCase()}/${app.name}`)} -- \\\n    ${ctl}`;
  if (app?.runtime === 'docker')
    return app.container
      ? `docker exec ${sh(app.container)} \\\n    ${ctl}`
      : `docker compose -p ${sh(app.project ?? '')} exec ${sh(app.service ?? '')} \\\n    ${ctl}`;
  return `sudo ${ctl}`;
}

/** What the role is called in the commands until the person fills it in: a syntax error as is. */
export const ROLE = '<its role>';

const FIND_HOLDER = `SELECT pid, usename AS role, state, now() - xact_start AS open_for
FROM pg_stat_activity
WHERE pid IN (SELECT unnest(pg_blocking_pids(pid)) FROM pg_stat_activity);`;

function queueSteps(a: Causes, s: CauseScene): RemedyStep[] {
  const top = a.causes[0]!;
  const limit = a.headline.facts.limitBytes;
  const name = s.root ? placeName(s.root) : String(a.headline.facts.consumer ?? '');
  const out: RemedyStep[] = [];
  const memory = s.root && typeof limit === 'number' ? memoryCommands(s.root, limit) : [];
  if (memory.length)
    out.push({
      id: 'memory',
      title: { key: 'causes.fix.memory.title', values: { name } },
      why: { key: `causes.fix.memory.why.${s.root!.runtime}`, values: { name } },
      commands: memory,
      note: {
        key:
          s.root!.runtime === 'docker' && !s.root!.service
            ? 'causes.fix.memory.note.dockerAlone'
            : `causes.fix.memory.note.${s.root!.runtime}`,
        values: { name },
      },
    });
  const ready = top.chain[0]?.facts.ready;
  out.push({
    id: 'prefetch',
    title: { key: 'causes.fix.prefetch.title', values: {} },
    why:
      typeof ready === 'number'
        ? {
            key: 'causes.fix.prefetch.why',
            values: { n: ready.toLocaleString('en'), count: ready },
            plural: ready,
          }
        : { key: 'causes.fix.prefetch.whyAny', values: {} },
    head: { key: 'causes.fix.prefetch.head', values: {} },
    commands: [{ tab: 'run', code: consumersCommand(s.app, s.vhost) }],
    note: { key: 'causes.fix.prefetch.note', values: { name } },
  });
  return out;
}

function lockSteps(a: Causes, s: CauseScene): RemedyStep[] {
  const name = s.root ? placeName(s.root) : String(a.headline.facts.holder ?? '');
  const psql: Line = { key: 'causes.fix.psql', values: {} };
  const values = { name };
  // Without its session id, the list of holders; ending one is only said, with its condition.
  if (s.pid === null)
    return [
      {
        id: 'find',
        title: { key: 'causes.fix.find.title', values },
        why: { key: 'causes.fix.find.why', values },
        head: psql,
        commands: [{ tab: 'sql', code: FIND_HOLDER }],
        note: { key: 'causes.fix.find.note', values },
      },
    ];
  // At work in its transaction, or not known to be idle: look, never end it.
  if (s.idle !== true)
    return [
      {
        id: 'look',
        title: { key: 'causes.fix.look.title', values },
        why: { key: 'causes.fix.look.why', values },
        head: psql,
        commands: [
          {
            tab: 'sql',
            code: `SELECT usename AS role, state, now() - xact_start AS open_for, query\nFROM pg_stat_activity\nWHERE pid = ${s.pid};`,
          },
        ],
      },
    ];
  return [
    {
      id: 'end',
      title: { key: 'causes.fix.end.title', values },
      why: { key: 'causes.fix.end.why', values },
      head: psql,
      // Only while that session is still idle in its transaction: an id can be another's later.
      commands: [
        {
          tab: 'sql',
          code: `SELECT usename AS role, pg_terminate_backend(pid) AS ended\nFROM pg_stat_activity\nWHERE pid = ${s.pid} AND state LIKE 'idle in transaction%';`,
          mark: String(s.pid),
        },
      ],
      note: { key: 'causes.fix.end.note', values },
    },
    {
      id: 'timeout',
      title: { key: 'causes.fix.timeout.title', values },
      why: { key: 'causes.fix.timeout.why', values },
      head: { key: 'causes.fix.timeout.head', values },
      commands: [
        {
          tab: 'sql',
          code: `ALTER ROLE ${ROLE}\n    SET idle_in_transaction_session_timeout = '60s';`,
          mark: ROLE,
        },
      ],
      note: { key: 'causes.fix.timeout.note', values },
    },
  ];
}

/** The steps for an answer's likely cause; none for a cause without a scene. */
export function remedySteps(a: Causes): RemedyStep[] {
  const s = a.state === 'likely' ? a.causes[0]?.scene : undefined;
  if (!s) return [];
  return s.kind === 'queue_consumer_oom' ? queueSteps(a, s) : lockSteps(a, s);
}

/** The page with every cause of this, where one exists. */
export const guideUrl = (s: CauseScene): string | null =>
  s.kind === 'queue_consumer_oom' ? 'https://watchlog.io/fix/rabbitmq/queue-no-consumers/' : null;
