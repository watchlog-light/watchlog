// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's getting-started emails (ADR-311), drawn as personal notes: the welcome right after
// the address is verified, "You haven't added anything yet" about a day later when nothing is
// watched (the last of them), the reminder a user asks for on the install page, and the
// install steps a user sends to themselves or a teammate. Every link carries `?from=<marker>`
// so a signed-in page that opens with it records email_link_followed; no tracking pixel.
// Where Uptime is off (self-hosted has none of these emails; a Cloud without Uptime), the
// website part is left out.
import type { PersonalEmailSpec } from '../../lib/mail.js';
import type { EmailMarker } from '../funnel/events.js';

export interface StartContext {
  /** The dashboard's address, without a trailing slash. */
  site: string;
  /** The first name; empty when only the address is known ("Hi,"). */
  name: string;
  /** Who signs: the name in WATCHLOG_LIFECYCLE_FROM ("Mohammad"), else null. */
  signer: string | null;
  uptime: boolean;
  /** The live demo, if this installation names one. */
  demoUrl: string | null;
  unsubscribeUrl?: string;
}

export type InstallKind = 'kubernetes' | 'server';

/** "Mohammad at WatchLog" → "Mohammad"; "WatchLog" or a bare address → null. */
export function signerOf(senderName: string): string | null {
  const n = senderName.replace(/\s+(at|from|@|-|–|—|,)\s*WatchLog(\s+Cloud)?$/i, '').trim();
  return n && !/^watchlog(\s+cloud)?$/i.test(n) ? n.slice(0, 60) : null;
}

const link = (site: string, path: string, from: EmailMarker, extra?: Record<string, string>) => {
  const q = new URLSearchParams({ ...(extra ?? {}), from });
  return `${site}${path}?${q.toString()}`;
};

const signature = (c: Pick<StartContext, 'signer'>, withLine: boolean) =>
  c.signer
    ? { name: c.signer, line: withLine ? 'I build WatchLog' : null }
    : { name: 'The WatchLog team', line: null };

const WHY = 'You got this because you signed up for WatchLog Cloud.';

/** Sent right after the address is verified. */
export function welcomeStartEmail(c: StartContext): PersonalEmailSpec {
  const from: EmailMarker = 'welcome-email';
  const notAtTerminal: PersonalEmailSpec['blocks'][number] = {
    p: [
      'Not at a terminal right now? ',
      { text: 'Email me the command', url: link(c.site, '/welcome', from, { send: 'me' }) },
      ', or ',
      { text: 'send it to a teammate', url: link(c.site, '/welcome', from, { send: 'teammate' }) },
      '.',
    ],
  };
  const stuck = {
    p: [
      c.signer
        ? 'If you get stuck, reply to this email. It comes to me.'
        : 'If you get stuck, reply to this email. A person reads it.',
    ],
  };
  return {
    layout: 'personal',
    subject: 'Welcome to WatchLog. The one-minute start.',
    preheader: c.uptime
      ? 'Give it the address of a website or an API: nothing to install.'
      : 'One read-only command puts the agent on a server or a cluster.',
    greeting: c.name ? `Hi ${c.name},` : 'Hi,',
    blocks: c.uptime
      ? [
          {
            p: [
              'Thanks for signing up. The quickest way to see WatchLog do something: give it the address of a website or an API. There’s nothing to install, and the first check comes back in about ten seconds.',
            ],
          },
          { button: { label: 'Add an address', url: link(c.site, '/welcome', from) } },
          {
            p: [
              'When you’re ready for the main thing, seeing ',
              { text: 'why', em: true },
              ' something broke, put the agent on a server or a cluster. It’s one command and it only reads.',
            ],
          },
          notAtTerminal,
          stuck,
        ]
      : [
          {
            p: [
              'Thanks for signing up. The way to see WatchLog do something: put the agent on a server or a cluster. It’s one command, it only reads, and the first data shows within a minute of it starting.',
            ],
          },
          { button: { label: 'Get the command', url: link(c.site, '/welcome', from) } },
          notAtTerminal,
          stuck,
        ],
    signature: signature(c, true),
    footer: { why: WHY, unsubscribeUrl: c.unsubscribeUrl ?? null },
  };
}

/** About a day after the sign-up, only while nothing is watched; the last of them. */
export function nothingYetEmail(c: StartContext & { daysAgo: number }): PersonalEmailSpec {
  const from: EmailMarker = 'nothing-yet-email';
  const when = c.daysAgo <= 1 ? 'yesterday' : `${c.daysAgo} days ago`;
  const demo = c.demoUrl
    ? [
        {
          p: [
            'Or just look first: the ',
            { text: 'live demo', url: c.demoUrl },
            ' is a small shop with real faults running.',
          ],
        },
      ]
    : [];
  return {
    layout: 'personal',
    subject: 'You haven’t added anything yet',
    preheader: c.uptime
      ? 'Two ways to start, whichever fits where you are.'
      : 'One read-only command starts it.',
    greeting: c.name ? `Hi ${c.name},` : 'Hi,',
    blocks: c.uptime
      ? [
          {
            p: [
              `You signed up ${when} and nothing is being watched yet. Two ways to start, pick whichever fits where you are:`,
            ],
          },
          {
            p: [
              { text: '1. A website or an API.', strong: true },
              ' A minute, nothing to install.',
            ],
          },
          { button: { label: 'Add an address', url: link(c.site, '/get-started', from) } },
          {
            p: [
              { text: '2. A server or a cluster.', strong: true },
              ' One read-only command. ',
              { text: 'Get the command', url: link(c.site, '/get-started', from) },
            ],
          },
          ...demo,
          { p: ['If something stopped you, reply and tell me what. One line is plenty.'] },
        ]
      : [
          {
            p: [
              `You signed up ${when} and nothing is being watched yet. One read-only command on a server or a cluster starts it.`,
            ],
          },
          { button: { label: 'Get the command', url: link(c.site, '/get-started', from) } },
          ...demo,
          { p: ['If something stopped you, reply and tell me what. One line is plenty.'] },
        ],
    signature: signature(c, false),
    footer: {
      text: 'This is the last email about getting started. You won’t get another unless you ask for a reminder.',
      unsubscribeUrl: c.unsubscribeUrl ?? null,
    },
  };
}

function steps(kind: InstallKind, installUrl: string): PersonalEmailSpec['blocks'] {
  return [
    {
      p: [
        { text: '1. Copy the command', strong: true },
        ' on the install page. It carries the key for this account, so it isn’t in this email: the page asks you to sign in first.',
      ],
    },
    { button: { label: 'Open the install page', url: installUrl } },
    {
      p:
        kind === 'kubernetes'
          ? [
              { text: '2. Run it where you have kubectl access to the cluster.', strong: true },
              ' It installs the agent in its own namespace.',
            ]
          : [
              { text: '2. Paste it in a terminal on your server.', strong: true },
              ' Run it as root or with sudo, on the Linux server you want to watch.',
            ],
    },
    {
      p: [
        { text: '3. Watch it connect.', strong: true },
        ' Usually within a minute of the command finishing; the page moves on by itself.',
      ],
    },
    {
      p: [
        'The agent only reads: it never changes your workloads, never reads Secrets, and never stores or sends environment values.',
      ],
    },
  ];
}

/** "Remind me tomorrow" on the install page: about 24 hours later, if nothing connected. */
export function reminderEmail(
  c: StartContext & { kind: InstallKind; clusterId: string; clusterName: string },
): PersonalEmailSpec {
  const url = link(c.site, '/welcome/install', 'reminder-email', { id: c.clusterId });
  return {
    layout: 'personal',
    subject: 'Your WatchLog install, as you asked',
    preheader: `${c.clusterName} hasn’t connected yet. Three steps, about two minutes.`,
    greeting: c.name ? `Hi ${c.name},` : 'Hi,',
    blocks: [
      {
        p: [
          `Yesterday you asked for a reminder. ${c.clusterName} hasn’t connected yet. Three steps, about two minutes:`,
        ],
      },
      ...steps(c.kind, url),
      { p: ['If something stops you, reply and tell me what. One line is plenty.'] },
    ],
    signature: signature(c, false),
    footer: {
      text: 'You asked for this reminder on the install page. It’s the only one.',
      why: WHY,
    },
  };
}

/** The install steps, sent by a signed-in user to themselves or to a teammate. */
export function stepsEmail(c: {
  site: string;
  signer: string | null;
  kind: InstallKind;
  clusterId: string;
  orgName: string;
  /** Who asked; null when they sent it to themselves. */
  senderEmail: string | null;
  /** The reader's first name when it is the user themselves. */
  name: string | null;
}): PersonalEmailSpec {
  const url = link(c.site, '/welcome/install', 'steps-email', { id: c.clusterId });
  const what =
    c.kind === 'kubernetes' ? 'a Kubernetes cluster' : 'a Linux server (with or without Docker)';
  const asked = c.senderEmail
    ? `${c.senderEmail} asked us to send you this: the steps to put the WatchLog agent on ${what} for ${c.orgName}. About two minutes.`
    : `You asked us to send you this: the steps to put the WatchLog agent on ${what}. About two minutes.`;
  return {
    layout: 'personal',
    subject:
      c.kind === 'kubernetes'
        ? 'Three steps to connect a Kubernetes cluster to WatchLog'
        : 'Three steps to connect a Linux server to WatchLog',
    preheader: c.senderEmail
      ? `${c.senderEmail} asked us to send you this.`
      : 'The install steps you asked for.',
    greeting: c.name ? `Hi ${c.name},` : 'Hi,',
    blocks: [{ p: [asked] }, ...steps(c.kind, url)],
    signature: signature(c, true),
    footer: {
      text: c.senderEmail
        ? `You won’t hear from us again: ${c.senderEmail} asked WatchLog to send this one email.`
        : 'You asked for this email on the install page. It’s the only one.',
    },
  };
}
