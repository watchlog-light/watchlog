// SPDX-License-Identifier: AGPL-3.0-only
// Quiet alerts' messages: merged Raw IP egress titles (servers and Kubernetes), "keeps
// failing", What happens next by reminder policy, the only reminder, m= on every link, the
// chat buttons and the weekly summary in every channel but webhooks.
import { describe, expect, it } from 'vitest';
import {
  deliver,
  slackBody,
  slackSummary,
  telegramMessage,
  telegramSummary,
  webhookBody,
} from '../src/modules/alerts/channels.js';
import type { MessagePayload } from '../src/modules/alerts/outbox.js';
import { renderMessage, renderSummary, type SummaryPayload } from '../src/modules/alerts/render.js';
import { alertText } from '../src/modules/alerts/text.js';
import { alertEmail, summaryEmail } from '../src/modules/emails/alerts.js';

const BASE = 'https://watchlog.example.org';
const AT = '2026-11-19T14:03:00.000Z';

const members = (n: number, labels: (i: number) => Record<string, string>) =>
  Array.from({ length: n }, (_, i) => ({ labels: labels(i + 1), connections: 74 }));

function rawIp(
  kind: 'server' | 'kubernetes',
  n: number,
  over: Partial<MessagePayload> = {},
): MessagePayload {
  const server = kind === 'server';
  const labels: Record<string, string> = server
    ? { node: 'web-01', destination: '203.0.113.0/24', port: '80' }
    : { namespace: 'shop', destination: '203.0.113.0/24', port: '80' };
  if (n === 1) {
    Object.assign(
      labels,
      server
        ? { workload: 'worker-1', workload_kind: 'ProcessGroup' }
        : { workload: 'api', workload_kind: 'Deployment' },
    );
  }
  return {
    version: 1,
    kind: 'firing',
    severity: 'warning',
    rule: { id: 'r1', key: 'egress.raw_ip', name: 'Raw IP egress' },
    cluster: { id: 'c1', name: server ? 'acme-fleet' : 'acme-prod', kind },
    items: [
      {
        alertId: 'a1',
        severity: 'warning',
        labels,
        details: {
          destination: '203.0.113.0/24',
          port: 80,
          connections: 74 * n,
          memberCount: n,
          members: members(n, (i) =>
            server
              ? ({ node: 'web-01', group: `worker-${i}` } as Record<string, string>)
              : ({ namespace: 'shop', workload: `api-${i}`, workload_kind: 'Deployment' } as Record<
                  string,
                  string
                >),
          ),
        },
        startedAt: '2026-11-19T14:02:00.000Z',
        firedAt: '2026-11-19T14:02:00.000Z',
        resolvedAt: null,
        expectable: true,
      },
    ],
    total: 1,
    at: AT,
    reminder: { policy: 'once', everySeconds: 86_400 },
    ...over,
  };
}

describe('merged Raw IP egress words', () => {
  it('Server: "11 process groups on web-01 connect to …", members in Where', () => {
    const m = renderMessage(rawIp('server', 11), BASE, { m: 'n-1' });
    const it0 = m.items[0]!;
    expect(it0.title).toBe(
      '11 process groups on web-01 connect to 203.0.113.0/24:80 by IP address',
    );
    expect(it0.why).toBe('about 74 connections in 10 min from each · no DNS name behind it');
    expect(it0.where).toBe('web-01 › worker-1, worker-2 and 9 more (process groups)');
    expect(it0.destination).toBe('203.0.113.0/24, port 80 · no DNS name behind it');
    expect(it0.expectedNote).toContain('quiet for these process groups and this destination');
    expect(it0.place).toBe('acme-fleet · since 14:02 UTC');
  });

  it('Server: services and containers have their own noun', () => {
    const p = rawIp('server', 3);
    p.items[0]!.details.members = members(3, (i) => ({ node: 'web-01', unit: `app-${i}.service` }));
    expect(renderMessage(p, BASE).items[0]!.title).toMatch(/^3 services on web-01 connect/);
    p.items[0]!.details.members = members(3, (i) => ({ node: 'web-01', container: `c-${i}` }));
    expect(renderMessage(p, BASE).items[0]!.title).toMatch(/^3 containers on web-01 connect/);
  });

  it('Kubernetes: "4 workloads in namespace shop connect to …"', () => {
    const m = renderMessage(rawIp('kubernetes', 4), BASE);
    expect(m.items[0]!.title).toBe(
      '4 workloads in namespace shop connect to 203.0.113.0/24:80 by IP address',
    );
    expect(m.items[0]!.where).toBe('namespace shop › api-1, api-2 and 2 more (workloads)');
    expect(m.items[0]!.expectedNote).toContain('these workloads');
  });

  it('one member keeps the single-source title, on both sides', () => {
    expect(renderMessage(rawIp('server', 1), BASE).items[0]!.title).toBe(
      'worker-1 connects to 203.0.113.0/24:80 by IP address',
    );
    expect(renderMessage(rawIp('kubernetes', 1), BASE).items[0]!.title).toBe(
      'api connects to 203.0.113.0/24:80 by IP address',
    );
  });
});

describe('job keeps failing', () => {
  const text = (labels: Record<string, string>) =>
    alertText({
      ruleKey: 'job.failed',
      ruleName: 'Scheduled job failed',
      labels,
      details: {
        failedRuns: 38,
        firstFailedAt: '2026-11-03T02:14:00Z',
        lastRunAt: '2026-11-19T02:14:00Z',
        lastRunFailed: true,
      },
      cluster: { name: 'x' },
      now: Date.parse(AT),
    });
  it('Server: a systemd timer', () => {
    const t = text({ node: 'web-01', job: 'backup.service' });
    expect(t.title).toBe('backup.service keeps failing');
    expect(t.why).toBe(
      '38 failed runs since 3 Nov · last run failed 02:14 UTC · resolves on the next successful run',
    );
  });
  it('Kubernetes: a CronJob', () => {
    expect(text({ namespace: 'shop', job: 'nightly-report' }).title).toBe(
      'nightly-report keeps failing',
    );
  });
});

describe('What happens next and the only reminder', () => {
  it('once: one reminder in 24 hours, then the weekly summary', () => {
    const m = renderMessage(rawIp('server', 11), BASE);
    expect(m.next).toMatch(/^One reminder in 24 hours if it is still firing\./);
    expect(m.nextShort).toBe('Next: one reminder in 24 hours, then the weekly summary.');
    expect(m.badge).toBe('Warning · firing');
  });
  it('repeat: every 4 hours; never: no reminders', () => {
    const rep = renderMessage(
      rawIp('server', 2, {
        severity: 'critical',
        reminder: { policy: 'repeat', everySeconds: 14_400 },
      }),
      BASE,
    );
    expect(rep.nextShort).toBe('Next: a reminder every 4 hours until it resolves.');
    const never = renderMessage(
      rawIp('server', 2, { reminder: { policy: 'never', everySeconds: 0 } }),
      BASE,
    );
    expect(never.next).toMatch(/^No reminders\./);
  });
  it('the only reminder says so, in the email', () => {
    const p = rawIp('server', 11, {
      kind: 'renotify',
      onlyReminder: true,
      at: '2026-11-20T14:02:00.000Z',
    });
    const m = renderMessage(p, BASE, { m: 'n-2' });
    expect(m.badge).toBe('Warning · still firing · only reminder');
    const e = alertEmail(p, m);
    expect(e.intro).toEqual(['It is still firing after 24 hours. This is the only reminder.']);
    expect(e.facts!.map((f) => f.label)).toEqual(['Since', 'Rule', 'Now']);
    expect(e.next!.text).toMatch(/^No more messages about this alert\./);
  });
  it('the firing email: Destination, two buttons, the note', () => {
    const p = rawIp('server', 11);
    const e = alertEmail(p, renderMessage(p, BASE, { m: 'n-1' }));
    expect(e.facts!.find((f) => f.label === 'Destination')?.value).toBe(
      '203.0.113.0/24, port 80 · no DNS name behind it',
    );
    expect(e.facts!.find((f) => f.label === 'Now')?.value).toBe(
      'About 74 connections in 10 min from each',
    );
    expect(e.button).toEqual({ label: 'Open the alert', url: `${BASE}/alerts/a1?m=n-1` });
    expect(e.secondary).toEqual({
      label: 'It’s expected',
      url: `${BASE}/alerts/a1?expected=1&m=n-1`,
    });
  });
  it('no "It\'s expected" without expectable', () => {
    const p = rawIp('server', 11);
    p.items[0]!.expectable = false;
    const m = renderMessage(p, BASE, { m: 'n-1' });
    expect(m.items[0]!.expectedLink).toBeNull();
    expect(alertEmail(p, m).secondary).toBeNull();
  });
});

describe('chat buttons and m=', () => {
  it('Telegram: an inline keyboard of URL buttons', () => {
    const msg = telegramMessage(renderMessage(rawIp('server', 11), BASE, { m: 'n-1' }));
    expect(msg.text.split('\n').slice(0, 2)).toEqual([
      '<b>WARNING · FIRING</b>',
      '<b>11 process groups on web-01 connect to <code>203.0.113.0/24:80</code> by IP address</b>',
    ]);
    expect(msg.text).toContain('<i>Next: one reminder in 24 hours, then the weekly summary.</i>');
    expect(msg.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: 'Open the alert', url: `${BASE}/alerts/a1?m=n-1` },
          { text: 'It’s expected', url: `${BASE}/alerts/a1?expected=1&m=n-1` },
        ],
      ],
    });
  });
  it('Telegram: links in the text where it refuses buttons (localhost)', () => {
    const msg = telegramMessage(
      renderMessage(rawIp('server', 11), 'http://localhost:4088', { m: 'n-1' }),
    );
    expect(msg.reply_markup).toBeUndefined();
    expect(msg.text).toContain(
      '<a href="http://localhost:4088/alerts/a1?m=n-1">Open the alert</a>',
    );
  });
  it('Slack: an actions block with url buttons', () => {
    const p = rawIp('kubernetes', 4);
    const body = slackBody(renderMessage(p, BASE, { m: 'n-1' }), p) as {
      attachments: { blocks: { type: string; elements?: { url: string }[] }[] }[];
    };
    const actions = body.attachments[0]!.blocks.find((b) => b.type === 'actions')!;
    expect(actions.elements!.map((e) => e.url)).toEqual([
      `${BASE}/alerts/a1?m=n-1`,
      `${BASE}/alerts/a1?expected=1&m=n-1`,
    ]);
  });
  it('webhooks: the same payload, its links carry m=', () => {
    const p = rawIp('server', 11);
    const w = webhookBody(p, renderMessage(p, BASE, { m: 'n-1' }), Date.parse(AT)) as {
      alerts: { link: string }[];
    };
    expect(w.alerts[0]!.link).toContain('m=n-1');
  });
});

const weekly: SummaryPayload = {
  version: 1,
  kind: 'summary',
  org: { id: 'o1', name: 'acme-fleet' },
  from: '2026-11-16T00:00:00.000Z',
  to: '2026-11-23T00:00:00.000Z',
  timeZone: 'UTC',
  fired: 3,
  resolved: 1,
  messagesSent: 5,
  open: [
    {
      alertId: 'a1',
      title: '11 process groups on web-01 connect to 203.0.113.0/24:80 by IP address',
      why: 'about 74 connections in 10 min from each',
      severity: 'warning',
      firedAt: '2026-11-04T22:03:00.000Z',
      rule: { id: 'r1', key: 'egress.raw_ip', name: 'Raw IP egress' },
      cluster: { id: 'c1', name: 'acme-fleet', kind: 'server' },
      expectable: true,
    },
    {
      alertId: 'a2',
      title: 'nightly-report keeps failing',
      why: null,
      severity: 'warning',
      firedAt: '2026-11-03T02:14:00.000Z',
      rule: { id: 'r2', key: 'job.failed', name: 'Scheduled job failed' },
      cluster: { id: 'c2', name: 'acme-prod', kind: 'kubernetes' },
      expectable: false,
    },
  ],
  resolvedThisWeek: [
    {
      alertId: 'a3',
      title: 'Disk on web-01 above 85%',
      firedAt: '2026-11-17T09:00:00.000Z',
      resolvedAt: '2026-11-17T12:00:00.000Z',
      cluster: null,
    },
  ],
};

describe('the weekly summary', () => {
  const s = renderSummary(weekly, BASE, { m: 'n-9' });
  it('says what is open, what resolved, with links carrying m=', () => {
    expect(s.title).toBe('2 alerts are still open in acme-fleet');
    expect(s.intro).toBe(
      '16 Nov to 22 Nov: 3 alerts fired, 1 resolved, 2 are still open. You got 5 messages about them.',
    );
    expect(s.open.map((o) => o.age)).toEqual(['open 18 days', 'open 19 days']);
    expect(s.open[0]!.second).toEqual({
      label: 'It’s expected',
      url: `${BASE}/alerts/a1?expected=1&m=n-9`,
    });
    expect(s.open[1]!.second!.label).toBe('Silence');
    expect(s.resolved).toEqual([
      'Disk on web-01 above 85%: fired on Tuesday, resolved after 3 hours.',
    ]);
    expect(s.alertsLink).toBe(`${BASE}/alerts?m=n-9`);
  });
  it('email, Telegram and Slack', () => {
    const e = summaryEmail(weekly, s);
    expect(e.badge).toBe('Weekly summary');
    expect(e.sections!.map((x) => x.label)).toEqual(['Still open', 'Resolved this week']);
    expect(e.footer.manage).toBe('Turn it off in Settings › Alert channels.');
    const tg = telegramSummary(s);
    expect(tg.text).toContain('<b>2 alerts are still open in acme-fleet</b>');
    expect(tg.reply_markup!.inline_keyboard[0]![0]!.url).toBe(`${BASE}/alerts?m=n-9`);
    expect(JSON.stringify(slackSummary(s))).toContain('Resolved this week');
  });
  it('is never sent to a webhook', async () => {
    await expect(
      deliver({ id: 'w', type: 'webhook', name: 'w', config: { url: BASE }, secret: {} }, weekly, {
        http: { post: () => Promise.reject(new Error('no call')) } as never,
        telegramApiUrl: '',
        deliveryId: 'n-9',
      }),
    ).rejects.toThrow('Webhooks get no weekly summary');
  });
});
