// SPDX-License-Identifier: AGPL-3.0-only
// Connecting an AI app by address (ADR-274): the MCP server's URL, Claude's "add a custom
// connector" link (or, on WatchLog Cloud, its listing in Claude's connector directory), where
// "Connect to ChatGPT" goes, and the few words the consent page and Connected apps show for an app.
import type { OAuthConsentQuestion } from '@watchlog/api-types';
import { LINKS } from '@/lib/links';

/** The MCP server's address: what claude.ai and ChatGPT connect to. */
export const mcpUrl = (base: string): string => `${base.replace(/\/+$/, '')}/mcp`;

/** Claude's form for a custom connector, with WatchLog's name and address filled in. */
export function addToClaudeUrl(mcp: string): string {
  return (
    'https://claude.ai/customize/connectors?modal=add-custom-connector' +
    `&connectorName=WatchLog&connectorUrl=${encodeURIComponent(mcp)}`
  );
}

/**
 * WatchLog Cloud's listing in Claude's connector directory (published 2026-12-09). The
 * listing connects to Cloud's MCP server, so only that server sends people to it.
 */
export const CLAUDE_DIRECTORY_URL = 'https://claude.ai/directory/connectors/watchlog';
export const CLOUD_MCP_URL = 'https://cloud.watchlog.io/mcp';

/**
 * "Add to Claude": on WatchLog Cloud, its listing in Claude's connector directory; anywhere
 * else (a self-hosted WatchLog, or a Cloud instance at another address, such as a test one),
 * Claude's custom connector form with this WatchLog's own address.
 */
export function addToClaude(mcp: string, cloud: boolean): { href: string; directory: boolean } {
  return cloud && mcp === CLOUD_MCP_URL
    ? { href: CLAUDE_DIRECTORY_URL, directory: true }
    : { href: addToClaudeUrl(mcp), directory: false };
}

/**
 * WatchLog Cloud's listing in ChatGPT's app directory: none yet (ADR-277). Until it is set,
 * "Connect to ChatGPT" opens the docs' ChatGPT steps.
 */
export const CHATGPT_DIRECTORY_URL = '';
export const CHATGPT_STEPS_URL = `${LINKS.mcp}#chatgpt`;

/**
 * "Connect to ChatGPT", like "Add to Claude": on WatchLog Cloud, its listing once there is one;
 * otherwise the docs' steps for adding WatchLog's address in ChatGPT.
 */
export function connectToChatGpt(
  mcp: string,
  cloud: boolean,
  listing: string = CHATGPT_DIRECTORY_URL,
): { href: string; directory: boolean } {
  return listing && cloud && mcp === CLOUD_MCP_URL
    ? { href: listing, directory: true }
    : { href: CHATGPT_STEPS_URL, directory: false };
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
