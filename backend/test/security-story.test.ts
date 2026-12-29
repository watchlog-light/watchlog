// SPDX-License-Identifier: AGPL-3.0-only
// An attack as one story (packages/security-words/story.js, ADR-357): what the page draws and
// says, what the steps are and when they are done, for the attacks of the two approved drawings
// and a guessed password; at the moment it is, at every moment of its past, and once it is over.
import { renderTemplate } from '@watchlog/cause-words';
import {
  circleFacts,
  CIRCLES,
  linkedWith,
  pastTitle,
  sayPhrase,
  storyOf,
  templateOf,
  type AttackItem,
  type PhraseValue,
  type StoryContext,
} from '@watchlog/security-words';
import { describe, expect, it } from 'vitest';
import {
  clusterAttack,
  guessedLogin,
  serverAttack,
  STRANGER,
} from '../../packages/security-words/test/attacks.js';

const SERVERS: StoryContext = { side: 'servers', name: 'production' };
const KUBERNETES: StoryContext = { side: 'kubernetes', name: 'production' };
const day = (t: string) => `2026-12-09T${t}Z`;

const say = (x: PhraseValue | null | undefined) =>
  sayPhrase(
    x,
    (key, values) => {
      const template = templateOf(key);
      if (template === undefined) throw new Error(`no words for ${key}`);
      return renderTemplate(template, values);
    },
    { at: (iso) => iso.slice(11, 16), date: (iso) => iso.slice(0, 10) },
  );
/** The story as somebody reads it: the drawing by its circles, the steps with a tick. */
function told(items: AttackItem[], ctx: StoryContext) {
  const s = storyOf(items, ctx);
  const names = new Map([...s.circles, ...s.more].map((c) => [c.id, say(c.title)]));
  return {
    says: [s.title, s.text, s.way].filter(Boolean).map(say).join(' '),
    circles: s.circles.map(
      (c) => `${c.side} ${c.depth} ${c.state}: ${say(c.title)}, ${say(c.sub)}`,
    ),
    lines: s.lines.map((l) => `${names.get(l.from)} ${l.live ? '=>' : '->'} ${names.get(l.to)}`),
    steps: s.steps.map((x) => `[${x.done ? 'x' : ' '}] ${say(x.title)}`),
    moments: s.moments.map((m) => `${m.at.slice(11, 16)} ${say(m.text)}`),
  };
}
const commands = (items: AttackItem[], ctx: StoryContext) =>
  storyOf(items, ctx).steps.flatMap((s) => (s.cmd ? [`${say(s.where)}: ${s.cmd}`] : []));

describe('the attack on a server', () => {
  it('is drawn from the stranger to the pool, with what they left behind', () => {
    expect(told(serverAttack(), { ...SERVERS, told: day('02:42:10.000') })).toMatchInlineSnapshot(`
      {
        "circles": [
          "left 0 bad: 203.0.113.50, the stranger",
          "inside 1 bad: Docker port, open, no password",
          "inside 2 bad: relaxed_noyce, their container",
          "inside 3 bad: /tmp/.x, hidden program",
          "right 4 bad: Mining pool, gets the coins",
          "inside 3 bad: New SSH key, lets them back in",
          "inside 3 bad: New cron job, runs a temporary file",
        ],
        "lines": [
          "203.0.113.50 -> Docker port",
          "Docker port -> relaxed_noyce",
          "relaxed_noyce -> /tmp/.x",
          "relaxed_noyce -> New SSH key",
          "relaxed_noyce -> New cron job",
          "/tmp/.x => Mining pool",
        ],
        "moments": [
          "02:41 They start a container",
          "02:42 WatchLog tells you",
          "02:44 It runs a hidden program",
          "02:44 It connects to a mining pool",
          "02:46 A new SSH key lets them back in",
          "02:46 A new cron job is made",
        ],
        "says": "Someone is inside web-2 They are using your CPU to mine coins.",
        "steps": [
          "[ ] Freeze their container",
          "[ ] Close Docker's port",
          "[ ] Take their SSH key out",
          "[ ] Take their cron job out",
          "[ ] Move to a new server",
        ],
      }
    `);
    expect(storyOf(serverAttack(), SERVERS)).toMatchObject({
      state: 'inside',
      began: day('02:41:46.000'),
      nodes: ['web-2'],
      done: 0,
    });
  });

  it('has a command for each step the agent can see, and says what it can not', () => {
    expect(commands(serverAttack(), SERVERS)).toMatchInlineSnapshot(`
      [
        "Run this on web-2: sudo docker pause 'relaxed_noyce'",
        "Run this on web-2: sudo iptables -I INPUT -p tcp --dport 2375 -j DROP && sudo ip6tables -I INPUT -p tcp --dport 2375 -j DROP",
        "Run this on web-2: sudo sed -i '2s/^/# /' "$(getent passwd 'root' | cut -d: -f6)/.ssh/authorized_keys"",
        "Run this on web-2: sudo mv '/etc/cron.d/syslogd' '/root/syslogd.cron'",
      ]
    `);
    const { steps } = storyOf(serverAttack(), SERVERS);
    expect(steps.map((s) => [s.kind, s.sees, s.mark])).toEqual([
      // What still runs isn't stopped because somebody says so; nor is a key or a job of theirs gone.
      ['stop', true, false],
      // A firewall outside the server may close a port that the agent still finds open.
      ['close', true, true],
      ['undo', true, false],
      ['undo', true, false],
      ['move', false, true],
    ]);
  });

  it('is what was known at each moment of its past', () => {
    const at = (t: string) => {
      const s = told(serverAttack(), { ...SERVERS, now: day(t) });
      return [s.circles.length, s.steps.length, s.moments.at(-1)];
    };
    expect(at('02:41:46.000')).toEqual([3, 3, '02:41 They start a container']);
    expect(at('02:44:05.000')).toEqual([4, 3, '02:44 It runs a hidden program']);
    expect(at('02:44:20.000')).toEqual([5, 3, '02:44 It connects to a mining pool']);
    expect(at('02:46:05.000')).toEqual([6, 4, '02:46 A new SSH key lets them back in']);
    expect(at('02:46:41.000')).toEqual([7, 5, '02:46 A new cron job is made']);
  });

  it('turns blue and green as its steps are done, and they are locked out with the last', () => {
    const stood = day('02:59:00.000');
    const frozen = serverAttack().map((i) =>
      i.key.includes('relaxed_noyce') ? { ...i, frozen: stood } : i,
    );
    const half = told(frozen, SERVERS);
    expect(half.says).toBe(
      'Someone was inside web-2 Nothing of theirs is running, but they can come back. 3 steps to go.',
    );
    expect(half.steps[0]).toBe('[x] Freeze their container');
    expect(half.circles).toContain('inside 2 frozen: relaxed_noyce, frozen');
    expect(half.circles).toContain('right 4 gone: Mining pool, gets nothing now');
    expect(half.lines.filter((l) => l.includes('=>'))).toEqual([]);

    const over = frozen.map((i) => (i.frozen ? i : { ...i, over: day('03:01:00.000') }));
    const done = told(over, SERVERS);
    expect(done.says).toBe(
      'They are locked out of web-2 Nothing of theirs is running. Now move to a new server.',
    );
    expect(done.circles).toMatchInlineSnapshot(`
      [
        "left 0 gone: 203.0.113.50, locked out",
        "inside 1 fixed: Docker port, closed",
        "inside 2 frozen: relaxed_noyce, frozen",
        "inside 3 frozen: /tmp/.x, frozen",
        "right 4 gone: Mining pool, gets nothing now",
        "inside 3 fixed: New SSH key, gone",
        "inside 3 fixed: New cron job, gone",
      ]
    `);
    expect(done.steps.map((s) => s.slice(0, 3))).toEqual(['[x]', '[x]', '[x]', '[x]', '[ ]']);
    // Before that moment of its past nothing was done yet.
    expect(told(over, { ...SERVERS, now: day('02:58:00.000') }).steps.join()).not.toContain('[x]');
    expect(storyOf(over, SERVERS).state).toBe('out');
    expect(say(pastTitle(over, SERVERS))).toBe('Someone mined coins on web-2');
  });

  it('takes "I did it" for what the agent can not see, and for nothing that is still there', () => {
    const marks = Object.fromEntries(
      storyOf(serverAttack(), SERVERS).steps.map((s) => [s.id, { at: day('03:00:00.000') }]),
    );
    const done = (items: AttackItem[]) =>
      storyOf(items, { ...SERVERS, marks }).steps.map((s) => s.how ?? s.done);
    expect(done(serverAttack())).toEqual([false, 'marked', false, false, 'marked']);
    // Said while the agent couldn't look there, it holds until it sees the thing again.
    const unseen = serverAttack().map((i) => ({ ...i, unseen: true }));
    expect(done(unseen)).toEqual(['marked', 'marked', 'marked', 'marked', 'marked']);
    expect(storyOf(unseen, SERVERS).state).toBe('inside');
    expect(storyOf(unseen, { ...SERVERS, marks }).state).toBe('out');
  });

  it('keeps what was known of an address when an agent that started again has forgotten it', () => {
    // An agent knows a pool by the name a program asked for, and a connection asks only once.
    const T = day('03:00:00.000');
    const forgot = serverAttack().map((i) =>
      i.code === 'mining'
        ? { ...i, unseen: true }
        : i.code === 'run_from_tmp'
          ? { ...i, facts: { ...i.facts, to: [{ addr: '198.51.100.7', port: 3333, at: T }] } }
          : i,
    );
    const frozen = forgot.map((i) => (/^(run|mining)/.test(i.code) ? { ...i, frozen: T } : i));
    const outside = (items: AttackItem[]) =>
      told(items, SERVERS).circles.filter((c) => c.startsWith('right'));
    expect(outside(forgot)).toEqual(['right 4 bad: Mining pool, gets the coins']);
    // Their container could start another one, but nothing talks to the pool now.
    expect(told(frozen, SERVERS).says).toContain('Someone is inside web-2');
    expect(outside(frozen)).toEqual(['right 4 gone: Mining pool, gets nothing now']);
    // One that nobody knew by a name.
    const unknown = (items: AttackItem[]) => outside(items.filter((i) => i.code !== 'mining'));
    expect(unknown(forgot)).toEqual(['right 4 odd: 198.51.100.7, it talks to this']);
    expect(unknown(frozen)).toEqual(['right 4 gone: 198.51.100.7, it talked to this']);
  });

  it('begins its replay before anything had happened, and claims nothing there', () => {
    const now = day('02:40:00.000');
    expect(storyOf(serverAttack(), { ...SERVERS, now }).state).toBe('before');
    expect(told(serverAttack(), { ...SERVERS, now })).toEqual({
      says: 'Before the attack Nothing of it was there yet.',
      circles: [],
      lines: [],
      steps: expect.not.arrayContaining([expect.stringContaining('[x]')]) as string[],
      moments: [],
    });
  });
});

describe('the attack on a cluster', () => {
  it('starts in the app they used, and asks about what only came at the same time', () => {
    const s = told(clusterAttack(), KUBERNETES);
    expect(s).toMatchInlineSnapshot(`
      {
        "circles": [
          "left 0 bad: 203.0.113.50, the stranger",
          "inside 1 bad: shop-api, started a shell",
          "inside 1 bad: node-helper, made at that time",
          "inside 2 bad: /tmp/.x, mines coins",
          "inside 2 bad: A shell, they type here",
          "right 4 bad: Mining pool, gets the coins",
        ],
        "lines": [
          "shop-api => A shell",
          "203.0.113.50 => shop-api",
          "node-helper -> /tmp/.x",
          "203.0.113.50 -> node-helper",
          "/tmp/.x => Mining pool",
        ],
        "moments": [
          "02:41 shop-api starts a shell",
          "02:41 Someone at 203.0.113.50 can type commands",
          "02:44 It runs a hidden program",
          "02:44 It connects to a mining pool",
        ],
        "says": "Someone is inside production They are using your CPU to mine coins.",
        "steps": [
          "[ ] Delete node-helper",
          "[ ] Take shop-api offline",
          "[ ] New cluster admin: is it yours?",
          "[ ] New CronJob: is it yours?",
          "[ ] Change what shop-api could read",
        ],
      }
    `);
    expect(storyOf(clusterAttack(), KUBERNETES).around.map((a) => say(a.title))).toEqual([
      'New cluster admin',
      'New CronJob',
    ]);
    expect(commands(clusterAttack(), KUBERNETES)).toMatchInlineSnapshot(`
      [
        "Run this where you use kubectl: kubectl -n 'shop' logs 'deployment/node-helper' --all-containers > 'node-helper.log' && kubectl -n 'shop' delete deployment 'node-helper'",
        "Run this where you use kubectl: kubectl -n 'shop' logs 'shop-api-5d9c7b6f4-x2k8p' --all-containers > 'shop-api-5d9c7b6f4-x2k8p.log' && kubectl -n 'shop' scale deployment 'shop-api' --replicas=0",
        "Run this where you use kubectl: kubectl delete clusterrolebinding 'node-helper'",
        "Run this where you use kubectl: kubectl -n 'shop' patch cronjob 'node-helper-check' -p '{"spec":{"suspend":true}}'",
      ]
    `);
    expect(say(pastTitle(clusterAttack(), KUBERNETES))).toBe('Someone mined coins in production');
  });

  it('stops the whole workload when their program came back in another pod', () => {
    /** The miner runs in an app of yours, that was there long before. */
    const first = (...facts: object[]) => {
      const items = clusterAttack();
      const miner = items.find((i) => i.code === 'mining')!;
      const its = facts.map((f, n) => ({
        ...miner,
        id: `${miner.id} ${n}`,
        facts: { ...miner.facts, made: undefined, ...f },
      }));
      const { steps } = storyOf([...items.filter((i) => i !== miner), ...its], KUBERNETES);
      return {
        says: `${say(steps[0]!.title)}. ${say(steps[0]!.text[0])}`,
        cmd: steps[0]!.cmd,
        steps,
      };
    };
    expect(first({}).says).toMatch(/^Replace the pod of node-helper\. This saves its log/);
    const pod = 'node-helper-7c4d9f8b5-k4m7n';
    const again = first({ again: true, pod });
    expect(again.says).toMatch(
      /^Take node-helper offline\. It came back in another pod, so it is in the image or the settings of node-helper\. This saves its log, then stops it\./,
    );
    expect(again.cmd).toBe(
      `kubectl -n 'shop' logs '${pod}' --all-containers > '${pod}.log' && kubectl -n 'shop' scale deployment 'node-helper' --replicas=0`,
    );
    // The same program in the pods of two nodes: one step, for both of them.
    const both = first({}, { node: 'worker-1', pod });
    expect(both.says).toMatch(/^Take node-helper offline/);
    expect(both.steps.filter((s) => s.kind === 'stop')).toHaveLength(1);
    expect(both.steps[0]!.items).toHaveLength(2);
    // What can't be scaled to nothing: words.
    const daemon = first({ again: true, pod, kind: 'DaemonSet' });
    expect(daemon.cmd).toBeUndefined();
    expect(daemon.says).toContain('Stop node-helper, and look at both before you start it again.');
  });
});

describe('a circle that is pressed', () => {
  const facts = (items: AttackItem[], ctx: StoryContext) => {
    const s = storyOf(items, ctx);
    return Object.fromEntries(
      s.circles.map((c) => {
        const { text, rows } = circleFacts(c, s, items, ctx);
        return [
          say(c.title),
          [text.map(say).join('. '), ...rows.map((r) => `${say(r.name)}: ${say(r.value)}`)].join(
            ' | ',
          ),
        ];
      }),
    );
  };

  it('tells what is known of it, and nothing else', () => {
    expect(facts(serverAttack(), SERVERS)).toMatchInlineSnapshot(`
      {
        "/tmp/.x": "A mining program is running. A program runs from a temporary folder | Started: 02:44 | File: /tmp/.x | CPU: 97% of a core | Runs as: root | By: sh | Talks to: pool.example",
        "203.0.113.50": "They came in from this address. | Came in: 02:41 | Through: Docker port",
        "Docker port": "Someone started a container from outside | Port: 2375 | Used: 02:41",
        "Mining pool": "The program sends its work there: your CPU makes coins for someone else. | Name: pool.example | Address: 198.51.100.7 | Port: 3333 | Since: 02:44",
        "New SSH key": "A new SSH key was added | Added: 02:46 | User: root | Line: 2 | Ends in: uJDp+Q6g",
        "New cron job": "A new job runs a program from a temporary folder | Added: 02:46 | Name: syslogd | In: /etc/cron.d",
        "relaxed_noyce": "Someone started a container from outside | Started: 02:41 | Image: alpine",
      }
    `);
    expect(facts(clusterAttack(), KUBERNETES)).toMatchInlineSnapshot(`
      {
        "/tmp/.x": "A mining program is running | Started: 02:44 | File: /tmp/.x | CPU: 97% of a core | Talks to: pool.example and 203.0.113.50",
        "203.0.113.50": "They came in from this address. | Came in: 02:41 | Through: shop-api",
        "A shell": "A shell is tied to an outside address | Started: 02:41 | File: /bin/busybox | Tied to: 203.0.113.50",
        "Mining pool": "The program sends its work there: your CPU makes coins for someone else. | Name: pool.example | Address: 198.51.100.7 | Port: 3333 | Since: 02:44",
        "node-helper": "It was made at that time. | Started: 02:43 | Namespace: shop | Pod: node-helper-7c4d9f8b5-q9w2e | Runs on: worker-2",
        "shop-api": "A web server, a database or an app started a shell | Namespace: shop | Pod: shop-api-5d9c7b6f4-x2k8p | Runs on: worker-2",
      }
    `);
    expect(facts(guessedLogin(), SERVERS)).toMatchInlineSnapshot(`
      {
        "/tmp/kdevtmp": "A program runs from a temporary folder | Started: 04:14 | File: /tmp/kdevtmp | Talks to: 198.51.100.20",
        "198.51.100.20": "A program of theirs talks to this address. | Address: 198.51.100.20 | Port: 443 | Since: 04:14",
        "203.0.113.50": "They came in from this address. | Came in: 04:12 | Through: SSH login | Wrong passwords before: 212",
        "SSH login": "A login worked after many wrong ones | Came in: 04:12 | As the user: test | With: a password | Wrong passwords before: 212",
      }
    `);
  });
});

describe('a guessed password', () => {
  it('is somebody inside while a program of theirs runs, and somebody who got in without one', () => {
    expect(told(guessedLogin(), SERVERS)).toMatchInlineSnapshot(`
      {
        "circles": [
          "left 0 bad: 203.0.113.50, the stranger",
          "inside 1 bad: SSH login, as test",
          "inside 2 bad: /tmp/kdevtmp, in a temporary folder",
          "right 4 odd: 198.51.100.20, it talks to this",
        ],
        "lines": [
          "203.0.113.50 -> SSH login",
          "SSH login -> /tmp/kdevtmp",
          "/tmp/kdevtmp => 198.51.100.20",
        ],
        "moments": [
          "04:12 They log in as test",
          "04:14 It runs /tmp/kdevtmp",
        ],
        "says": "Someone is inside web-1 A program of theirs is running.",
        "steps": [
          "[ ] Stop /tmp/kdevtmp",
          "[ ] Change test's password",
          "[ ] Move to a new server",
        ],
      }
    `);
    const [login] = guessedLogin();
    const alone = told([login!], SERVERS);
    expect(alone.says).toMatchInlineSnapshot(
      `"Someone got into web-1 They guessed the password of test."`,
    );
    expect(storyOf([login!], SERVERS).state).toBe('got_in');
  });
});

describe('what is still there', () => {
  const PROGRAM = {
    node: 'web-4',
    kind: 'container',
    name: 'shop',
    path: '/tmp/a',
    since: day('05:00:00.000'),
  };
  const item = (code: string, key: string, more: Partial<AttackItem> = {}): AttackItem => ({
    id: `${code} ${key}`,
    code,
    key,
    level: 'break-in',
    link: 'sign',
    at: day('05:00:00.000'),
    found: day('05:00:30.000'),
    ...more,
    facts: { ...PROGRAM, ...more.facts },
  });
  const later = day('06:00:00.000');
  const state = (items: AttackItem[]) => {
    const s = storyOf(items, SERVERS);
    return [s.state, ...s.steps.map((x) => `[${x.done ? 'x' : ' '}] ${say(x.title)}`)];
  };

  it('is a program that got out of its container, until that one is stopped', () => {
    const escape = item('container_escape', 'web-4 container shop', {
      facts: { path: '/usr/bin/nsenter' },
    });
    expect(state([escape])).toEqual([
      'inside',
      '[ ] Stop /usr/bin/nsenter',
      '[ ] Move to a new server',
    ]);
    expect(storyOf([escape], SERVERS).steps[0]!.cmd).toBe("sudo docker restart 'shop'");
    expect(state([{ ...escape, over: later }])).toEqual([
      'stopped',
      '[x] Stop /usr/bin/nsenter',
      '[ ] Move to a new server',
    ]);
    // It ended by itself before anybody saw it: somebody was in it, and nobody knows how.
    const { says } = told([{ ...escape, over: day('05:00:10.000') }], SERVERS);
    expect(says).toMatchInlineSnapshot(
      `"Nothing of theirs is running on web-4 Now move to a new server. We don't know how they came in."`,
    );
  });

  it('is a shell they opened through a port, also once the port is closed', () => {
    const pod = {
      kind: 'Deployment',
      namespace: 'shop',
      name: 'api',
      pod: 'api-1',
      path: '/bin/sh',
    };
    const shell = item('container_shell', 'web-4 Deployment shop/api', {
      facts: { ...pod, used: true, from: { addr: STRANGER, port: 10250 } },
    });
    const door = item('kube_api_open', 'web-4', {
      level: 'fix',
      link: 'door',
      over: later,
      facts: { path: undefined, kind: undefined, name: undefined, grade: 'reached' },
    });
    const steps = (items: AttackItem[]) =>
      told(items, KUBERNETES).steps.concat(storyOf(items, KUBERNETES).state);
    expect(steps([shell, door])).toEqual([
      '[ ] Replace the pod of api',
      "[x] Close the kubelet's port",
      '[ ] Change what api could read',
      'inside',
    ]);
    expect(steps([{ ...shell, over: later }, door])).toEqual([
      '[x] Replace the pod of api',
      "[x] Close the kubelet's port",
      '[ ] Change what api could read',
      'out',
    ]);
  });

  it('may be a program that only hangs together with theirs: it is asked, and nothing is green', () => {
    const miner = item('mining', 'web-4 container shop /tmp/a', { over: later });
    const other = item('run_from_tmp', 'web-4 container shop /tmp/b', {
      level: 'odd',
      link: 'linked',
      facts: { path: '/tmp/b' },
    });
    const s = storyOf([miner, other], SERVERS);
    expect(told([miner, other], SERVERS).says).toMatchInlineSnapshot(
      `"Someone was inside web-4 A program that is linked to them still runs. 1 step to go. We don't know how they came in."`,
    );
    expect(s.steps.map((x) => [say(x.title), x.done, x.ours, x.mark])).toEqual([
      ['Stop /tmp/a', true, false, true],
      ['Stop /tmp/b', false, true, false],
      ['Change what shop could read', false, false, true],
    ]);
    expect(s.steps[1]!.text.map(say).join(' ')).toBe(
      'It is linked to them, but it may be yours. This stops /tmp/b. Its file stays, so you can look at it later.',
    );
    expect(storyOf([miner, { ...other, over: later }], SERVERS).state).toBe('stopped');
  });

  it('is stopped in its own container only, though another one has a file of that name', () => {
    const two = ['one', 'two'].map((name) =>
      item('mining', `web-4 container ${name} /tmp/a`, { facts: { name } }),
    );
    const stops = storyOf(two, SERVERS).steps.filter((x) => x.kind === 'stop');
    expect(stops.map((x) => x.cmd!.slice(0, 24))).toEqual([
      "sudo docker top 'one' -e",
      "sudo docker top 'two' -e",
    ]);
    // What many programs share isn't stopped by its file at all.
    const node = item('mining', 'web-4 service app.service /usr/local/bin/node', {
      facts: { kind: 'service', name: 'app.service', path: '/usr/local/bin/node' },
    });
    expect(storyOf([node], SERVERS).steps[0]!.cmd).toBeUndefined();
  });

  it('is an app they came in through: said to be offline while their program runs in it, it is not', () => {
    const shell = item('server_shell', 'web-4 container shop node', {
      level: 'odd',
      link: 'linked',
      facts: { path: '/bin/sh', by: 'node' },
    });
    const miner = item('mining', 'web-4 container shop /tmp/a');
    const [step] = storyOf([shell, miner], SERVERS).steps;
    expect([say(step!.title), step!.mark]).toEqual(['Take shop offline', false]);
    const over = [shell, miner].map((i) => ({ ...i, over: later }));
    expect(storyOf(over, SERVERS).steps[0]!.mark).toBe(true);
  });

  it('is drawn also when programs started each other in a ring', () => {
    const at = (n: number) => day(`05:${10 + n}:00.000`);
    const program = (code: string, path: string, n: number, more: object = {}) =>
      item(code, `web-4 ${path}`, { at: at(n), facts: { path, since: at(n), ...more } });
    // Seven that are worse, so that the ring itself isn't drawn.
    const worse = Array.from({ length: 7 }, (_, n) => program('mining', `/tmp/m${n}`, n));
    const ring = [
      program('run_from_tmp', '/tmp/a', 10, { of: '/tmp/c' }),
      program('run_from_tmp', '/tmp/b', 11, { of: '/tmp/a' }),
      program('run_from_tmp', '/tmp/c', 12, { of: '/tmp/b' }),
    ];
    // A cron job starts a loader, that one starts a worker, and the worker writes the cron job.
    const cron = { kind: 'service', name: 'cron.service' };
    const job = [
      program('run_from_tmp', '/tmp/loader', 13, { ...cron, from: { job: 'j1' } }),
      program('run_from_tmp', '/tmp/worker', 14, { ...cron, of: '/tmp/loader' }),
      item('cron_downloads', 'web-4 j1', {
        at: at(15),
        facts: { ...cron, path: undefined, name: 'x', by: { path: '/tmp/worker', where: cron } },
      }),
    ];
    delete job[2]!.facts.path;
    for (const items of [ring, job, [...worse, ...ring], [...worse, ...job]]) {
      const s = storyOf(items, SERVERS);
      expect(s.circles).toHaveLength(Math.min(CIRCLES, s.circles.length + s.more.length));
      expect(s.state).toBe('inside');
    }
  });
});

describe('what the story does not know', () => {
  const program = (n: number, more: Partial<AttackItem> = {}): AttackItem => ({
    id: `run_memory_only web-3 process ${n}`,
    code: 'run_memory_only',
    key: `web-3 process ${n}`,
    level: 'break-in',
    link: 'sign',
    at: day(`05:0${n}:00.000`),
    found: day(`05:0${n}:30.000`),
    facts: {
      node: 'web-3',
      kind: 'container',
      name: `app-${n}`,
      path: `/usr/bin/tool${n}`,
      since: day(`05:0${n}:00.000`),
    },
    ...more,
  });

  it('is said: how they came in, with the doors that stand open there', () => {
    expect(told([program(1)], SERVERS).says).toMatchInlineSnapshot(
      `"Someone is inside web-3 A program of theirs is running. We don't know how they came in."`,
    );
    const door: AttackItem = {
      id: 'redis_open web-3:6379',
      code: 'redis_open',
      key: 'web-3:6379',
      level: 'fix',
      link: 'door',
      at: day('05:01:00.000'),
      found: day('05:01:00.000'),
      facts: { node: 'web-3', port: 6379, app: 'redis', grade: 'reached' },
    };
    expect(told([program(1), door], SERVERS).says).toMatchInlineSnapshot(
      `"Someone is inside web-3 A program of theirs is running. We don't know how they came in. Open there: Redis."`,
    );
  });

  it('draws seven circles, and counts the others', () => {
    const many = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => program(n));
    const s = storyOf(many, SERVERS);
    expect(s.circles).toHaveLength(CIRCLES);
    expect(s.circles.length + s.more.length).toBe(18);
    // A line ends only at circles that are drawn.
    const drawn = new Set(s.circles.map((c) => c.id));
    for (const l of s.lines) expect(drawn.has(l.from) && drawn.has(l.to)).toBe(true);
    // Every step stays, drawn or not.
    expect(s.steps.filter((x) => x.kind === 'stop')).toHaveLength(9);
  });

  it('draws what still runs before what is over', () => {
    const over = (n: number): AttackItem => ({ ...program(n), over: day('06:00:00.000') });
    const items = [...[1, 2, 3, 4, 5, 6].map(over), program(7), program(8)];
    const drawn = storyOf(items, SERVERS).circles.map((c) => c.items[0]);
    for (const i of items.slice(-2)) expect(drawn).toContain(i.id);
    // Afterwards the first ones come first again.
    const after = storyOf(
      items.map((i) => ({ ...i, over: day('06:00:00.000') })),
      SERVERS,
    );
    expect(after.circles.map((c) => c.items[0])).not.toContain(items.at(-1)!.id);
  });

  it('leaves an app alone again once nothing of theirs is in it', () => {
    const app = (over?: string) =>
      storyOf([{ ...program(1), ...(over ? { over } : {}) }], SERVERS).circles.find(
        (c) => c.kind === 'app' || c.kind === 'box',
      )!;
    expect([app().state, say(app().sub)]).toEqual(['odd', expect.stringMatching(/^your /)]);
    const after = app(day('06:00:00.000'));
    expect([after.state, say(after.sub)]).toEqual(['fixed', say(app().sub)]);
  });

  it('names the servers that say nothing any more', () => {
    const s = storyOf(serverAttack(), { ...SERVERS, silent: ['web-2', 'elsewhere'] });
    expect(say(s.silent)).toMatchInlineSnapshot(
      `"web-2 stopped sending. We can't see whether they are still there."`,
    );
  });
});

describe('names the attacker chose', () => {
  const named = (name: string): AttackItem[] =>
    serverAttack().map((i) => ({
      ...i,
      facts: { ...i.facts, ...(i.facts.name === 'relaxed_noyce' ? { name } : {}) },
    }));

  it.each(['x; rm -rf /', '$(reboot)', "a'b", '-v', 'a b', '`id`', 'a\nb'])(
    'never stand in a command: %j',
    (name) => {
      const s = storyOf(named(name), SERVERS);
      const freeze = s.steps.find((x) => x.id.startsWith('freeze'))!;
      expect(freeze.cmd).toBeUndefined();
      for (const x of s.steps) expect(x.cmd ?? '').not.toContain(name);
    },
  );
});

describe('what hangs together', () => {
  const ids = (items: AttackItem[], seed: string) =>
    [...linkedWith(items, [items.find((i) => i.code === seed)!.id])].map((x) => x.split(' ')[0]);

  it('is what shares a program, a place, a login or an address', () => {
    expect(ids(serverAttack(), 'mining').sort()).toEqual([
      'cron_downloads',
      'docker_api_open',
      'docker_api_open',
      'mining',
      'run_from_tmp',
      'ssh_key_new',
    ]);
    // The new admin and the CronJob share nothing with them that anybody can see.
    expect(ids(clusterAttack(), 'mining').sort()).toEqual([
      'mining',
      'reverse_shell',
      'server_shell',
    ]);
  });

  it('is not the same private address, and not the service that starts everything', () => {
    const [login, program] = guessedLogin();
    const inside = { ...login!, facts: { ...login!.facts, addr: '10.0.0.1' } };
    const other: AttackItem = {
      ...program!,
      facts: {
        ...program!.facts,
        kind: 'service',
        name: 'cron',
        from: { user: 'ana', addr: '10.0.0.1' },
      },
    };
    expect(linkedWith([inside, other], [other.id])).toEqual(new Set([other.id]));
    expect(STRANGER).toBe(login!.facts.addr);
  });
});
