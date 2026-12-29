// SPDX-License-Identifier: AGPL-3.0-only
// The attack of the approved drawing as the agent of the server would tell it, minute by minute:
// Docker's port stands open, a stranger starts a container, it mines coins, leaves an SSH key and
// a cron job. `Times` are the minutes at which each of it is undone.
import type { StoredReport } from '../src/modules/security/evaluate.js';
import type { Program, ReportedContainer } from '../src/modules/security/report.js';

export const STRANGER = '203.0.113.50';
export const POOL = '198.51.100.7';
export const KEY_OF_THEIRS = 'SHA256:K+6EEHN8GJY1ogwG0Zeu2UQMjoZwiJad0D2uJDp+Q6g';

export interface Times {
  frozen?: number;
  unfrozen?: number;
  removed?: number;
  closed?: number;
  key?: number;
  job?: number;
  silent?: number;
}

const where = { kind: 'container', name: 'relaxed_noyce' };
const by = { path: '/bin/busybox', where };

/** The container they started, and what it runs. */
export const theirs = (at: (min: number) => number) => ({
  box: {
    name: 'relaxed_noyce',
    image: 'alpine',
    privileged: true,
    root: true,
    since: at(0),
    from: { addr: STRANGER, port: 2375 },
  } as ReportedContainer,
  miner: {
    path: '/tmp/.x',
    is: ['temp', 'dot'],
    where,
    since: at(2),
    root: true,
    cpu: 97,
    hot: true,
    to: [{ addr: POOL, port: 3333, name: 'pool.example', what: 'pool', open: true, at: at(2) }],
  } as Program,
});

/** What the agent's report says of it at a minute; `at` gives a minute's unix time. */
export function attackAt(
  min: number,
  at: (min: number) => number,
  t: Times = {},
): Pick<StoredReport, 'ports' | 'containers' | 'programs' | 'changes'> {
  const { box, miner } = theirs(at);
  const paused = min >= (t.frozen ?? Infinity) && min < (t.unfrozen ?? Infinity);
  const there = min >= 0 && min < (t.removed ?? Infinity);
  const open = min < (t.closed ?? Infinity);
  const keys = min >= 4 && min < (t.key ?? Infinity);
  const jobs = min >= 5 && min < (t.job ?? Infinity);
  return {
    ports: open ? [{ port: 2375, bound: 'all', kind: 'docker', login: 'none', v6: true }] : [],
    containers: there ? [{ ...box, ...(paused ? { paused: true } : {}) }] : [],
    programs: there && min >= 2 ? [paused ? { ...miner, hot: undefined } : miner] : [],
    changes: {
      keys: keys
        ? [
            {
              id: 'k1',
              name: 'root',
              root: true,
              type: 'ED25519',
              print: KEY_OF_THEIRS,
              line: 2,
              file: 'authorized_keys',
              since: at(4),
              by,
            },
          ]
        : [],
      jobs: jobs
        ? [{ id: 'j1', source: '/etc/cron.d', name: 'syslogd', how: 'temp', since: at(5), by }]
        : [],
    },
  } as unknown as ReturnType<typeof attackAt>;
}
