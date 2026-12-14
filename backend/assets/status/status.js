// SPDX-License-Identifier: AGPL-3.0-only
// The public status page's one script (ADR-290, slice 3), served as a file: the page's
// Content-Security-Policy allows no inline script. It shows times in the visitor's own zone,
// checks for a newer snapshot every 60 s, and says so when the snapshot is old, which a cache
// can serve while our server is down: then the page never claims all is well.

/** A snapshot older than this is stale. */
export const STALE_AFTER_MS = 5 * 60_000;

/**
 * Since when the status is unknown: the snapshot's time when it is older than `staleAfterMs`
 * at `now`, else null. A snapshot from the future (a visitor's clock behind) is not stale.
 */
export function staleSince(generatedAt, now, staleAfterMs = STALE_AFTER_MS) {
  if (!Number.isFinite(generatedAt) || !Number.isFinite(now)) return null;
  return now - generatedAt > staleAfterMs ? generatedAt : null;
}

/** "20 seconds ago", "4 minutes ago", "2 hours ago": how long since `at`. */
export function ago(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return s === 1 ? '1 second ago' : `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 48) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

const FORMATS = {
  time: { hour: '2-digit', minute: '2-digit' },
  date: { month: 'short', day: 'numeric' },
  datetime: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
};

function localise(root) {
  for (const el of root.querySelectorAll('time[datetime][data-fmt]')) {
    const at = Date.parse(el.getAttribute('datetime'));
    const fmt = FORMATS[el.dataset.fmt];
    if (Number.isFinite(at) && fmt)
      el.textContent = new Intl.DateTimeFormat(undefined, fmt).format(at);
  }
}

function tick(body) {
  const generatedAt = Number(body.dataset.generated);
  const now = Date.now();
  const updated = document.getElementById('updated-ago');
  if (updated) updated.textContent = ago(generatedAt, now);
  const since = staleSince(generatedAt, now);
  const banner = document.getElementById('stale');
  body.classList.toggle('is-stale', since !== null);
  if (banner) {
    banner.hidden = since === null;
    const t = document.getElementById('stale-since');
    if (t && since !== null) {
      t.textContent = new Intl.DateTimeFormat(undefined, FORMATS.time).format(since);
    }
  }
}

async function refresh(body) {
  try {
    const res = await fetch(body.dataset.json, { cache: 'no-cache', credentials: 'omit' });
    if (!res.ok) return;
    const snap = await res.json();
    if (Number(snap.generatedAt) > Number(body.dataset.generated)) location.reload();
  } catch {
    // Unreachable: the page stays, and the staleness check speaks for it.
  }
}

function start() {
  const body = document.body;
  localise(document);
  tick(body);
  setInterval(() => tick(body), 15_000);
  if (body.dataset.json) setInterval(() => void refresh(body), 60_000);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
