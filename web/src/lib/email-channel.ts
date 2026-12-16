// SPDX-License-Identifier: AGPL-3.0-only
import type { AlertChannelList, CreatedAlertChannel } from '@watchlog/api-types';
import { api } from '@/api/client';

/**
 * The email channel to the signed-in person's own address: theirs if there is one, else a
 * new one, used for every rule when it is the org's first channel (`everyRule`). Null when it
 * can't be had; the caller goes on without it (Settings › Alerts adds one later). Onboarding's
 * first monitor (ADR-176) and a claimed measurement (ADR-296) both alert to it.
 */
export async function emailChannel(
  email: string | undefined,
  name: string,
): Promise<{ id: string; everyRule: boolean } | null> {
  if (!email) return null;
  try {
    const list = (await api<AlertChannelList>('/alert-channels')).channels;
    const mine = list.find(
      (c) =>
        c.type === 'email' &&
        c.config.recipients?.some((r) => r.toLowerCase() === email.toLowerCase()),
    );
    if (mine) return { id: mine.id, everyRule: false };
    const made = await api<CreatedAlertChannel>('/alert-channels', {
      method: 'POST',
      body: {
        type: 'email',
        name,
        settings: { recipients: [email] },
        useForAllRules: list.length === 0,
      },
    });
    return { id: made.channel.id, everyRule: list.length === 0 };
  } catch {
    return null;
  }
}

/** The channel's id alone (onboarding's first monitor names it). */
export async function emailChannelFor(
  email: string | undefined,
  name: string,
): Promise<string | null> {
  return (await emailChannel(email, name))?.id ?? null;
}
