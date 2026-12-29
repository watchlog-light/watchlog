// SPDX-License-Identifier: AGPL-3.0-only
// What is known of one circle of an attack's drawing (story.js, ADR-357): the findings it stands
// for, and their facts, one to a line. Nothing is here that isn't a fact of a finding.
import { isOutside, placeKey } from './links.js';
import { listOf, rowsOf } from './rows.js';

const p = (key, values) => (values ? { key, values } : { key });
const unique = (all) => [...new Set(all.filter(Boolean))];
const earliest = (all) => all.filter(Boolean).sort()[0];
const latest = (all) => all.filter(Boolean).sort().at(-1);
/** So many addresses, names or titles are written out. */
const MOST = 3;
/** The kinds that stand outside: what is known of them is in the programs that talk to them. */
const WHAT = { pool: 'pool', tor: 'tor' };
const SAYS = new Set(['who', 'pool', 'tor', 'others', 'address']);

/**
 * `story` is storyOf's, `all` the findings it was made of. `text` says what the circle is,
 * `rows` are its facts by name.
 */
export function circleFacts(circle, story, all, ctx) {
  const own = all.filter((i) => circle.items.includes(i.id));
  const place = circle.id.startsWith('place ') ? circle.id.slice(6) : null;
  const inside = place
    ? all.filter((i) => i.link !== 'time' && placeKey(i.facts.node ?? '', i.facts) === place)
    : [];
  const its = own.length > 0 ? own : inside;
  // The same thing by several findings: together they know the most.
  const f = Object.assign({}, ...its.map((i) => i.facts));
  const rows = [];
  const add = (name, value) => {
    if (value !== undefined && value !== null && value !== '')
      rows.push({ name: p(`fact.${name}`), value });
  };
  const when = (name, iso) => add(name, iso && { at: iso });
  const names = (list) => {
    const all = unique(list);
    return all.length > 0 ? listOf(all.slice(0, MOST)) : undefined;
  };
  const machine = p(`machine.${ctx.side}`);
  const titleOf = (id) => [...story.circles, ...story.more].find((c) => c.id === id)?.title;
  const since = earliest(its.map((i) => i.facts.since));

  switch (circle.kind) {
    case 'who':
      when('came', circle.at);
      add('through', titleOf(story.lines.find((l) => l.from === circle.id)?.to));
      add('wrong', f.wrong);
      break;
    case 'door':
      add('port', f.port ?? f.from?.port);
      when('used', circle.at);
      break;
    case 'login':
      when('came', circle.at);
      add('as', f.user);
      add('with', p(`way.${['key', 'password', 'certificate'].includes(f.way) ? f.way : 'other'}`));
      add('ends', f.key && f.key.slice(-8));
      add('wrong', f.wrong);
      break;
    case 'box':
    case 'app':
      when('started', earliest(inside.map((i) => i.facts.made)) ?? (f.used ? f.since : undefined));
      add('image', f.image);
      add('namespace', f.namespace);
      add('pod', f.pod);
      if (inside.some((i) => i.facts.power) || f.powerful)
        add('reaches', p('fact.whole', { machine }));
      if (ctx.side === 'kubernetes') add('on', f.node);
      break;
    case 'program':
      when('started', since);
      add('path', f.path);
      if (!f.path) add('file', p('fact.no_file'));
      else if (its.some((i) => i.code === 'run_deleted' || i.facts.signs?.includes('gone')))
        add('file', p('fact.gone'));
      if (f.cpu >= 1) add('cpu', p('fact.core', { n: Math.round(f.cpu) }));
      if (f.root) add('rights', 'root');
      add('by', f.by);
      add('talks', names((f.to ?? []).map((t) => t.name ?? t.addr)));
      if (f.tied) add('tied', f.tied.addr);
      break;
    case 'pool':
    case 'tor':
    case 'address': {
      const to = all
        .filter((i) => i.link !== 'time')
        .flatMap((i) => i.facts.to ?? [])
        .filter((t) =>
          WHAT[circle.kind]
            ? t.what === WHAT[circle.kind]
            : circle.id === `address ${t.addr}` && isOutside(t.addr),
        );
      add('name', names(to.map((t) => t.name)));
      add('address', names(to.map((t) => t.addr)));
      add('port', names(to.map((t) => t.port && String(t.port))));
      when('since', earliest(to.map((t) => t.at)) ?? circle.at);
      break;
    }
    case 'others': {
      const scan = all.find((i) => i.code === 'attacking_others')?.facts ?? {};
      add('port', scan.port);
      add('how_many', scan.n);
      when('since', circle.at);
      break;
    }
    case 'key':
      when('added', since);
      add('user', f.user);
      add('line', f.line);
      add('ends', f.print && f.print.slice(-8));
      break;
    case 'user':
      when('added', since ?? f.createdAt);
      add('user', f.user ?? names((f.subjects ?? []).map((x) => x.name)));
      add('group', f.group === 'uid0' ? 'root' : f.group);
      add('name', f.binding);
      break;
    case 'job':
    case 'service':
      when('added', since);
      add('name', f.name);
      add('namespace', f.namespace);
      add('in', f.file);
      break;
    case 'log':
    case 'secret':
    case 'machine':
      when('when', circle.at);
      add('path', circle.kind === 'log' ? f.file : undefined);
      add('by', f.path ?? f.by);
      break;
    default:
      when('changed', since ?? circle.at);
      add('path', f.file ?? f.name);
  }
  if (its.length > 0 && its.every((i) => i.over)) when('over', latest(its.map((i) => i.over)));
  else if (its.length > 0 && its.every((i) => i.over || i.frozen))
    when('frozen', latest(its.map((i) => i.frozen)));
  const titles = rowsOf(own, { side: ctx.side, machines: 1 }).map((r) => r.title);
  if (titles.length === 0 && circle.kind === 'box') titles.push(p('fact.say_box'));
  return {
    text: SAYS.has(circle.kind) ? [p(`fact.say_${circle.kind}`)] : titles.slice(0, MOST),
    rows,
  };
}
