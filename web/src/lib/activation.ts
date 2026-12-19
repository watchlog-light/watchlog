// SPDX-License-Identifier: AGPL-3.0-only
// Helpers of Cloud's first minutes (ADR-311): the welcome page, the install page, the first
// result and the Get started tab.
import type { CreateClusterResponse, IssueTokenResponse } from '@watchlog/api-types';
import type { LocationQuery } from 'vue-router';
import { api, ApiError, hasProblemType, ProblemType } from '@/api/client';
import {
  EMAIL_MARKERS,
  funnel,
  problemCode,
  type EmailMarker,
  type InstallKind,
} from '@/api/cloud';
import type { ShownInstall } from '@/stores/start';

/**
 * "Welcome, Mira." Only a name the person gave (or GitHub or Google did): the sign-up form's
 * fallback is the address's local part, which isn't a name to greet anyone by.
 */
export function firstName(user: { name: string; email: string } | null | undefined): string {
  if (!user) return '';
  const name = user.name.trim();
  if (!name || name === user.email.split('@')[0]) return '';
  return name.split(/\s+/)[0] ?? '';
}

/** A name for the cluster or fleet made behind "Show the command": no form to fill in. */
export function defaultName(slug: string | undefined, kind: InstallKind, n = 1): string {
  const base = (slug ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  const name = `${base || 'my'}-${kind === 'server' ? 'servers' : 'cluster'}`;
  return n > 1 ? `${name}-${n}` : name;
}

export type InstallStart =
  | { ok: true; shown: ShownInstall }
  | { ok: false; reason: 'verify' | 'limit' | 'forbidden' | 'error'; error?: unknown };

/**
 * The cluster or fleet behind "Show the command": one made earlier and never connected is used
 * again (a new key, the old one stays until revoked); otherwise a new one with a default name.
 * Free holds one: an unconnected one of the other kind goes first, as the old wizard did.
 */
export async function startInstall(
  kind: InstallKind,
  slug: string | undefined,
  pending: { id: string; name: string; kind: InstallKind }[],
): Promise<InstallStart> {
  try {
    const same = pending.find((p) => p.kind === kind);
    if (same) {
      const res = await api<IssueTokenResponse>(`/clusters/${encodeURIComponent(same.id)}/tokens`, {
        method: 'POST',
      });
      return { ok: true, shown: { ...same, install: res.install } };
    }
    let cleared = false;
    for (let n = 1; n <= 5; n++) {
      try {
        const res = await api<CreateClusterResponse>('/clusters', {
          method: 'POST',
          body: { name: defaultName(slug, kind, n), kind },
        });
        return {
          ok: true,
          shown: {
            id: res.cluster.id,
            name: res.cluster.name,
            kind: res.cluster.kind,
            install: res.install,
          },
        };
      } catch (err) {
        if (hasProblemType(err, ProblemType.nameTaken)) continue;
        const other = pending.find((p) => p.kind !== kind);
        if (!cleared && other && problemCode(err) === 'plan-limit') {
          await api(`/clusters/${encodeURIComponent(other.id)}`, { method: 'DELETE' });
          cleared = true;
          n--;
          continue;
        }
        throw err;
      }
    }
    return { ok: false, reason: 'error' };
  } catch (err) {
    if (hasProblemType(err, ProblemType.emailUnverified)) return { ok: false, reason: 'verify' };
    if (err instanceof ApiError && err.status === 409)
      return { ok: false, reason: 'limit', error: err };
    if (err instanceof ApiError && err.status === 403) return { ok: false, reason: 'forbidden' };
    return { ok: false, reason: 'error', error: err };
  }
}

/** A link from one of our emails (`?from=welcome-email`): recorded once it is followed. */
export function emailMarkerOf(query: LocationQuery): EmailMarker | null {
  const from = query.from;
  return typeof from === 'string' && (EMAIL_MARKERS as readonly string[]).includes(from)
    ? (from as EmailMarker)
    : null;
}

export function recordEmailLink(query: LocationQuery): void {
  const which = emailMarkerOf(query);
  if (which) funnel('email_link_followed', { which });
}

/** "next in 4:32". */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
