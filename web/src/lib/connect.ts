// SPDX-License-Identifier: AGPL-3.0-only
// Connecting an AI app by address (ADR-274): the MCP server's URL, Claude's "add a custom
// connector" link, and the few words the consent page and Connected apps show for an app.
import type { OAuthConsentQuestion } from '@watchlog/api-types';

/** The MCP server's address: what claude.ai and ChatGPT connect to. */
export const mcpUrl = (base: string): string => `${base.replace(/\/+$/, '')}/mcp`;

/** Claude's form for a custom connector, with WatchLog's name and address filled in. */
export function addToClaudeUrl(mcp: string): string {
  return (
    'https://claude.ai/customize/connectors?modal=add-custom-connector' +
    `&connectorName=WatchLog&connectorUrl=${encodeURIComponent(mcp)}`
  );
}

/** The host of a client ID that is a URL (an app described by a document), else null. */
export function documentHost(clientId: string): string | null {
  try {
    const u = new URL(clientId);
    return u.protocol === 'https:' ? u.host : null;
  } catch {
    return null;
  }
}

/**
 * An app's name for the page: its own (the backend has cleaned it, at most 100 characters),
 * else the host of its document, else null for the page's "An app".
 */
export function appName(client: OAuthConsentQuestion['client']): string | null {
  return client.name?.trim() || documentHost(client.clientId);
}

/** One letter for an app's tile; no logo is fetched (ADR-274). */
export function monogram(name: string | null): string {
  const first = [...(name ?? '').trim()][0];
  return first && /\p{L}|\p{N}/u.test(first) ? first.toUpperCase() : '?';
}

/** The authorization request's own parameters, from the page's query, for the decision. */
export function requestParams(query: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) if (typeof v === 'string') out[k] = v;
  return out;
}
