// SPDX-License-Identifier: AGPL-3.0-only
// What ties two findings to one attack (SPEC §4.20, ADR-357): the same program, the same place it
// runs in, the same login, a key or an account of theirs, the same address outside, the same open
// port. Nothing else does: two things that only came at the same time are said to have done so.

/** Services that run what everybody starts: to share one says nothing. */
const SHARED =
  /^(crond?|sshd?|atd|docker|containerd|crio|kubelet|k3s(-agent)?|systemd-.*|user@\d+)(\.service)?$/;
const INSIDE =
  /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.|^(::1?$|f[cd]|fe[89ab])/i;
export const KUBELET = 10250;
/** An address of the internet: many share a private one, such as a gateway's. */
export const isOutside = (a) => typeof a === 'string' && a !== '' && !INSIDE.test(a);

/** Where something runs, when that is one application's own place; null for a login or cron. */
export function placeKey(node, w) {
  if (!w?.kind || !w.name) return null;
  if (w.namespace !== undefined) return `${w.namespace}/${w.kind}/${w.name}`;
  if (w.kind === 'container') return `${node} container ${w.name}`;
  if ((w.kind === 'service' || w.kind === 'process') && !SHARED.test(w.name))
    return `${node} ${w.kind} ${w.name}`;
  return null;
}
/** One program in its place. */
export const programKey = (node, w, path) =>
  `${node} ${w?.kind ?? ''} ${w?.namespace ?? ''}/${w?.name ?? ''} ${path}`;

/** When it happened, as far as anybody knows. */
export const whenOf = (i) => i.facts.at ?? i.facts.since ?? i.facts.createdAt ?? i.found;
/** The ports that take orders from anyone, by the check that finds them open. */
export const ORDERS = ['docker_api_open', 'kube_api_open'];
export const isLogin = (code) => code.startsWith('login_') && code !== 'login_log_emptied';
/** Something a program did or is; what changed says in `by` which one did it. */
export const isProgram = (i) => Object.hasOwn(i.facts, 'path');

/** Addresses somebody came from, and accounts that are theirs, with the moment they became so. */
export function theirs(items) {
  const addresses = new Set();
  const accounts = new Map();
  for (const { code, level, facts: f, ...i } of items) {
    const at = Date.parse(whenOf({ facts: f, ...i }));
    if (isLogin(code)) addresses.add(f.addr);
    if (f.tied) addresses.add(f.tied.addr);
    if (f.used) addresses.add(f.addr ?? f.from?.addr);
    const own =
      code === 'user_new' ||
      (code === 'user_admin' && (f.made || f.group === 'uid0')) ||
      (code === 'login_after_guessing' && level === 'break-in');
    const name = `${f.node ?? ''} ${f.user}`;
    if (own && f.user && !(accounts.get(name) <= at)) accounts.set(name, at);
  }
  return { addresses: new Set([...addresses].filter(isOutside)), accounts };
}

/** What a finding can share with others. */
function handles(i, known) {
  const { code, facts: f } = i;
  const node = f.node ?? '';
  const out = new Set();
  const address = (a) => known.addresses.has(a) && out.add(`address ${a}`);
  const place = (w) => {
    const at = placeKey(node, w);
    if (at) out.add(`place ${at}`);
  };
  const from = (x) => {
    if (x?.user && x.addr) out.add(`login ${node} ${x.user} ${x.addr}`);
    if (x?.job) out.add(`job ${node} ${x.job}`);
    if (x?.unit) out.add(`unit ${node} ${x.unit}`);
    address(x?.addr);
  };
  if (isLogin(code) && f.user) {
    from(f);
    if (f.key) out.add(`key ${f.key}`);
  } else if (isProgram(i)) {
    place(f);
    out.add(`program ${programKey(node, f, f.path)}`);
    if (f.of) out.add(`program ${programKey(node, f, f.of)}`);
    from(f.from);
    address(f.tied?.addr);
    for (const t of f.to ?? []) address(t.addr);
  } else if (f.destination || f.used) {
    place(f);
    address(f.destination);
  }
  if (code === 'docker_api_open') out.add(`port ${node} ${f.port}`);
  if (code === 'kube_api_open') out.add(`port ${node} ${KUBELET}`);
  if (f.used) {
    address(f.addr);
    if (code === 'container_shell') out.add(`port ${node} ${f.from?.port}`);
  }
  // Who wrote a key, a job, a service or an account; of programs `by` is only a name.
  if (f.by && typeof f.by === 'object') {
    place(f.by.where);
    if (f.by.path !== undefined) out.add(`program ${programKey(node, f.by.where, f.by.path)}`);
    from(f.by.from);
  }
  if (code === 'ssh_key_new') out.add(`key ${f.print}`);
  if (code === 'cron_downloads') out.add(`job ${node} ${i.key.slice(node.length + 1)}`);
  if (code === 'service_new') out.add(`unit ${node} ${f.name}`);
  const account = `${node} ${f.user}`;
  // A colleague's login from before the account was theirs isn't a part of it.
  if (f.user && Date.parse(whenOf(i)) >= known.accounts.get(account) - 60_000)
    out.add(`account ${account}`);
  return out;
}

/** The findings that hang together with those of `seeds` (their ids), directly or through others. */
export function linkedWith(items, seeds) {
  const known = theirs(items);
  const its = new Map(items.map((i) => [i.id, handles(i, known)]));
  const by = new Map();
  for (const [id, hs] of its) for (const h of hs) by.set(h, [...(by.get(h) ?? []), id]);
  const out = new Set(seeds.filter((id) => its.has(id)));
  const next = [...out];
  while (next.length > 0)
    for (const h of its.get(next.pop()))
      for (const id of by.get(h))
        if (!out.has(id)) {
          out.add(id);
          next.push(id);
        }
  return out;
}
