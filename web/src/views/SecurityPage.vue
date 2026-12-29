<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type {
  KubePodList,
  SecurityAnswer,
  SecurityContainers,
  SecurityIncident,
  SecurityTries,
  SecurityVisits,
  DockerContainerList,
  ServiceMap,
} from '@watchlog/api-types';
import {
  couldLook,
  type SecurityArea,
  type SecurityFinding,
  type StoryStep,
} from '@watchlog/security-words';
import { Hourglass, Shield } from '@lucide/vue';
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '@/api/client';
import AgentUpdateDialog from '@/components/agents/AgentUpdateDialog.vue';
import SecurityOurs from '@/components/security/SecurityOurs.vue';
import SecurityPast from '@/components/security/SecurityPast.vue';
import SecurityRow from '@/components/security/SecurityRow.vue';
import SecurityAttack from '@/components/security/attack/SecurityAttack.vue';
import WholeWords from '@/components/security/WholeWords.vue';
import SecurityTabs, { type TabItem } from '@/components/security/scenes/SecurityTabs.vue';
import { TAB_ICON } from '@/components/security/scenes/areaIcons';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useCardSize } from '@/composables/useCardSize';
import { useLoader } from '@/composables/useLoader';
import { useMotion, type Motion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { usePro } from '@/composables/usePro';
import { LINKS } from '@/lib/links';
import {
  answersOf,
  everythingIn,
  headline,
  momentWords,
  plainOf,
  rowsFor,
  speaker,
  stillOf,
  tilesOf,
  tooOld,
  unseenOf,
  WINDOW_S,
  type AnswerHow,
  type Mood,
  type Row,
} from '@/lib/security';
import { reachDetail, reachOf, standsFor, type Cell, type Runs } from '@/lib/securityReach';
import {
  atDoors,
  belowOrb,
  doorDetail,
  doorHead,
  doorsOf,
  firstDoor,
  hourDetail,
  lightsSay,
  loginDetail,
  marksOf,
  orbDetail,
  orbScene,
  placed,
  remembered,
  sameDoor,
  TABS,
  wallHead,
  wallOf,
  type Door,
  type SceneDetail,
  type Tab,
  type VisitCounts,
} from '@/lib/securityScenes';
import { useAttackStore } from '@/stores/attack';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useToastStore } from '@/stores/toast';

// A scene is loaded when its tab is opened.
const SecurityOrb = defineAsyncComponent(
  () => import('@/components/security/scenes/SecurityOrb.vue'),
);
const SceneDoors = defineAsyncComponent(
  () => import('@/components/security/scenes/SceneDoors.vue'),
);
const SceneLogins = defineAsyncComponent(
  () => import('@/components/security/scenes/SceneLogins.vue'),
);
const SceneReach = defineAsyncComponent(
  () => import('@/components/security/scenes/SceneReach.vue'),
);
const SceneSide = defineAsyncComponent(() => import('@/components/security/scenes/SceneSide.vue'));
const ScenePlain = defineAsyncComponent(
  () => import('@/components/security/scenes/ScenePlain.vue'),
);

// Security (SPEC §4.20): whether somebody is inside a cluster or a fleet, what stands open there,
// who came by or was turned away, what changed, and what helps. It is one card (ADR-360): the
// headline, a tab for each area, its scene with a side box, the findings a scene can't draw, and
// everything that was checked. It only says what an agent saw; where one couldn't look, that is a
// row of its own and never "All fine", and then the page doesn't say that nobody got in. While an
// attack is on, its card stands on top (ADR-357).
const { t } = useI18n();
const clusters = useClustersStore();
const root = ref<HTMLElement | null>(null);
const { size, shape } = useCardSize(root);

const page = useLoader(async () => {
  let cluster = await clusters.ensure();
  if (!cluster) return null;
  const { id } = cluster;
  const [answer, tried] = await Promise.all([
    api<SecurityAnswer>(`/security?cluster=${id}`),
    // The page stands without them.
    api<SecurityTries>(`/security/tries?cluster=${id}`).catch(() => null),
  ]);
  // The list may be from before its first agent came.
  if (!answer.machines.length && !cluster.firstSeenAt)
    cluster = (await clusters.load()).find((c) => c.id === id) ?? cluster;
  return { cluster, answer, tried };
});
const cluster = computed(() => page.data.value?.cluster ?? null);
const answer = computed(() => page.data.value?.answer ?? null);
/** When what is shown was loaded, while a later try failed: then nothing here is green for sure. */
const loadedAt = ref(0);
watch(page.data, () => (loadedAt.value = Date.now()));
const stale = computed(() => !!page.error.value && page.loaded.value);
const calm = (mood: Mood): Mood => (stale.value && mood === 'ok' ? 'calm' : mood);

/** No agent ever reported: there is nothing to look at yet, and nothing wrong. */
const waiting = computed(
  () => !!answer.value && !answer.value.machines.length && !cluster.value?.firstSeenAt,
);
const auth = useAuthStore();

const now = ref(Date.now());
const s = computed(() => speaker((key, values, n) => t(key, values, n), now.value));
const rows = computed(() => (answer.value ? rowsFor(answer.value) : []));
/** Who was turned away at SSH; it stands still while the page is paused. */
const tries = shallowRef<SecurityTries | null>(null);
/** Counts up each time more tries were seen: only then dots fall on the wall. */
const rose = ref(0);
const headlineAt = ref<HTMLElement | null>(null);
const looked = computed(() => !!answer.value && couldLook(answer.value));
/** The agents are too old to look for a break-in: the button is on top then. */
const allOld = computed(() => !!answer.value && tooOld(answer.value));

// ---- who comes by: asked as often as its window is long ----

const paused = ref(false);
const visits = shallowRef<SecurityVisits | null>(null);
/** The visits were asked for once: the doors have their order now. */
const visited = ref(false);

async function loadVisits() {
  const c = cluster.value;
  if (!answer.value || !c || paused.value) return;
  const v = await api<SecurityVisits>(`/security/visits?cluster=${c.id}`);
  // Another cluster was picked, or the page was paused, while this was on its way.
  if (cluster.value?.id !== c.id || paused.value) return;
  now.value = Date.now();
  visits.value = v;
}
const seen = useMotion(root);
const motion = computed<Motion>(() =>
  seen.value === 'off' ? 'off' : paused.value ? 'paused' : seen.value,
);
const counts = computed<VisitCounts | null>(() =>
  visits.value
    ? Object.fromEntries(
        visits.value.lanes.map((v) => [v.id, { public: v.public, private: v.private }]),
      )
    : null,
);

// ---- "No, that wasn't us" (ADR-360) ----

// The server has no such answer, because it changes nothing there: the finding stays open until
// somebody deals with it. This browser remembers it, so that a reload doesn't bring back "All fine".
const NOT_OURS = 'watchlog.security.notours.';
/** The finding of the login somebody said wasn't theirs. */
const notOurs = ref<string | null>(null);
function sayNotOurs(id: string | null) {
  notOurs.value = id;
  const key = `${NOT_OURS}${cluster.value?.id}`;
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    // Without storage it lasts until the page is left.
  }
}
watch(
  () => [cluster.value?.id, answer.value] as const,
  ([id, a], before) => {
    if (!id || !a) return;
    if (id !== before?.[0]) {
      try {
        notOurs.value = localStorage.getItem(`${NOT_OURS}${id}`);
      } catch {
        notOurs.value = null;
      }
    }
    // It was dealt with, or it is too long ago.
    if (notOurs.value && !a.findings.some((f) => f.id === notOurs.value)) sayNotOurs(null);
  },
  { immediate: true },
);
const stranger = computed(
  () =>
    (answer.value?.findings.find((f) => f.id === notOurs.value) as SecurityFinding | undefined) ??
    null,
);

// ---- the tabs ----

const tab = ref<Tab>('now');
const openRow = ref<string | null>(null);
const updating = ref(false);
/** Every tab but "Right now" is about one area. */
const area = computed<SecurityArea | null>(() => (tab.value === 'now' ? null : tab.value));

/** The doors since the tab was opened: one that was closed since then stays where it was. */
const before = shallowRef<Door[]>([]);
const doors = computed(() =>
  answer.value
    ? doorsOf(s.value, answer.value, {
        tries: tries.value,
        visits: counts.value,
        before: before.value,
      })
    : [],
);
watch(
  [doors, visited],
  ([its, known]) => {
    if (known) before.value = remembered(before.value, its);
  },
  { immediate: true },
);
const toClose = computed(() => doors.value.filter((d) => d.kind === 'fix').length);

/** One sentence on top; while an attack is on, the attack stands there instead. */
const top = computed(() => {
  if (!answer.value || answer.value.incident) return null;
  const its = headline(s.value, answer.value, rows.value, {
    tries: tries.value,
    doors: toClose.value,
    notOurs: stranger.value,
  });
  return {
    ...its,
    line: [its.line, its.note].filter(Boolean).join(' '),
    mood: calm(its.mood),
  };
});

const orb = computed(() => (answer.value ? orbScene(s.value, answer.value, doors.value) : null));
/** Right now, on its tab: how many came in the last half minute. */
const nowTab = computed<TabItem>(() => {
  const n = orb.value?.total ?? 0;
  const say = n
    ? s.value.page('scene.nowTab.visits', { n: n.toLocaleString('en') }, n)
    : s.value.page(orb.value?.counts ? 'scene.nowTab.quiet' : 'scene.nowTab.blind');
  return {
    tab: 'now',
    name: t('security.scene.now'),
    short: say,
    say,
    mood: stranger.value ? 'bad' : calm(orb.value?.counts ? 'ok' : 'calm'),
    icon: TAB_ICON.now,
  };
});
/** While an attack is on there is no sphere: what happens right now is the attack. */
const tabs = computed<TabItem[]>(() =>
  answer.value
    ? [
        ...(attacked.value ? [] : [nowTab.value]),
        ...tilesOf(s.value, answer.value, rows.value, {
          doors: toClose.value,
          notYours: !!stranger.value,
        }).map((x) => ({
          tab: x.area as Tab,
          name: x.name,
          short: x.short,
          say: x.say,
          mood: calm(x.mood),
          icon: TAB_ICON[x.area],
        })),
      ].sort((x, y) => TABS.indexOf(x.tab) - TABS.indexOf(y.tab))
    : [],
);
/** Another tab: nothing in it is pressed yet, and a door that was closed goes to its place. */
function pickTab(x: Tab) {
  tab.value = x;
  openRow.value = openMark.value = openHour.value = null;
  openDoor.value = openCell.value = null;
  before.value = [];
  had.value = new Set();
}

// ---- the scenes ----

const openDoor = shallowRef<Door | null>(null);
const activeDoor = computed(() => {
  const its = openDoor.value;
  const same = its ? doors.value.filter((d) => sameDoor(d, its)) : [];
  return same.find((d) => d.kind === its!.kind) ?? same[0] ?? firstDoor(doors.value);
});
// What stood open first stays pressed when it closes, instead of the next one.
watch([activeDoor, visited], ([d, known]) => {
  if (tab.value === 'ports' && known && d) openDoor.value ??= d;
});
const allDoors = ref(false);

const openMark = ref<string | null>(null);
const openHour = ref<number | null>(null);
const wall = computed(() =>
  wallOf(s.value, tries.value?.hours ?? new Array<number | null>(24).fill(null), now.value, {
    shape: shape.value,
    total: tries.value?.total,
  }),
);
const marks = computed(() =>
  answer.value ? marksOf(s.value, answer.value, now.value, notOurs.value) : [],
);
/** The ones that stand on the wall: a narrow one has twelve hours. */
const onWall = computed(() => placed(marks.value, wall.value).map((p) => p.mark));
/** What the side box of the logins is about: a login, or an hour. */
const login = computed(() => {
  if (openHour.value !== null) return { hour: openHour.value };
  const mark =
    onWall.value.find((m) => m.id === openMark.value) ??
    onWall.value.find((m) => m.kind !== 'ask') ??
    onWall.value.at(-1);
  if (mark) return { mark };
  const hours = tries.value?.hours ?? [];
  const last = hours.findLastIndex((n) => !!n);
  return { hour: last < 0 ? hours.length - 1 : last };
});

// Containers: what runs where is read when the tab is opened, and again every two minutes.
const RUNS_MS = 120_000;
const runs = shallowRef<Runs | null>(null);
const runsFailed = ref(false);
let runsAt = 0;
/** What was risky since the tab was opened. */
const had = shallowRef<ReadonlySet<string>>(new Set());
async function loadRuns() {
  const c = cluster.value;
  const a = answer.value;
  if (!c || !a) return;
  const { id } = c;
  runsAt = Date.now();
  // The inventory has their images, and names those of a server nobody could look at.
  const more =
    a.side === 'servers' &&
    (a.machines.some((m) => m.blind) ||
      a.checks.some((x) => x.area === 'containers' && x.blind?.length));
  try {
    const [containers, pods, docker, map] = await Promise.all([
      api<SecurityContainers>(`/security/containers?cluster=${id}`),
      a.side === 'kubernetes' ? api<KubePodList>(`/clusters/${id}/pods`) : null,
      a.side === 'servers'
        ? api<DockerContainerList>(`/clusters/${id}/docker/containers?range=300`).catch((e) => {
            if (more) throw e;
            return null;
          })
        : null,
      // The picture stands without it: then it has no lines.
      api<ServiceMap>(`/clusters/${id}/service-map`).catch(() => null),
    ]);
    if (cluster.value?.id !== id) return;
    runsFailed.value = false;
    runs.value = {
      looked: containers,
      ...(pods ? { pods: pods.pods } : {}),
      ...(docker
        ? {
            containers: docker.containers
              .filter((x) => x.state === 'running')
              .map((x) => ({
                server: x.host,
                name: x.name,
                image: x.image,
                ...(x.composeService ? { service: x.composeService } : {}),
              })),
          }
        : {}),
      map,
    };
  } catch {
    if (cluster.value?.id === id) runsFailed.value = true;
  }
}
const refreshRuns = () =>
  tab.value === 'containers' && Date.now() - runsAt >= RUNS_MS - 1000 ? loadRuns() : undefined;
const reach = computed(() =>
  answer.value && runs.value ? reachOf(answer.value, runs.value, had.value) : null,
);
watch(reach, (its) => {
  if (tab.value !== 'containers' || !its) return;
  const risky = its.risky.filter((c) => c.findings.length && !had.value.has(c.key));
  if (risky.length) had.value = new Set([...had.value, ...risky.map((c) => c.key)]);
});
// Somebody took a power away, or gave one: what the checks looked at is another answer now.
const powers = computed(() =>
  rows.value
    .filter((r) => r.area === 'containers')
    .flatMap((r) => (r.findings as SecurityAnswer['findings']).map((f) => f.id))
    .sort()
    .join(),
);
watch([tab, powers], ([x, its], [was, old]) => {
  if (x === 'containers' && (was !== x || its !== old)) void loadRuns();
});
const openCell = shallowRef<Pick<Cell, 'id' | 'key'> | null>(null);
const activeCell = computed(() => {
  const all = reach.value;
  if (!all) return null;
  const its = openCell.value;
  // A pod that was replaced has another name: its workload is the same.
  return (
    (its && (all.cells.get(its.id) ?? [...all.cells.values()].find((c) => c.key === its.key))) ??
    all.risky[0] ??
    all.ordinary ??
    all.cells.values().next().value ??
    null
  );
});
watch(activeCell, (c) => {
  if (tab.value === 'containers' && c) openCell.value ??= c;
});
const pickCell = (id: string) => (openCell.value = reach.value?.cells.get(id) ?? null);

/** Which drawing the open tab has now: none where there is nothing to draw. */
const drawn = computed<'now' | 'ports' | 'logins' | 'containers' | null>(() => {
  switch (tab.value) {
    case 'now':
      return orb.value ? 'now' : null;
    case 'ports':
      return doors.value.length ? 'ports' : null;
    case 'logins':
      // Nobody tried, and nobody logged in who is to check: an empty wall says nothing.
      return wall.value.total || onWall.value.length ? 'logins' : null;
    case 'containers':
      // While it loads, and when loading failed, the words stand there.
      return reach.value?.homes.length ? 'containers' : null;
    default:
      return null;
  }
});
const loadingRuns = computed(
  () => tab.value === 'containers' && looked.value && !runs.value && !runsFailed.value,
);

/** The side box for the open scene and what is pressed in it. */
const detail = computed<SceneDetail | null>(() => {
  const a = answer.value;
  if (!a) return null;
  if (drawn.value === 'now')
    return orbDetail(s.value, a, doors.value, {
      tries: tries.value,
      hours: visits.value?.hours ?? [],
      logins: marks.value.filter((m) => m.kind === 'ask').length,
      notOurs: stranger.value,
    });
  if (drawn.value === 'ports')
    return activeDoor.value
      ? doorDetail(s.value, a, activeDoor.value, rows.value, tries.value)
      : null;
  if (drawn.value === 'logins')
    return login.value.mark
      ? loginDetail(s.value, a, login.value.mark)
      : hourDetail(s.value, login.value.hour!, tries.value?.hours ?? [], tries.value, now.value);
  if (drawn.value === 'containers' && activeCell.value)
    return reachDetail(s.value, a, reach.value!, activeCell.value);
  return null;
});
function onJump() {
  const to = detail.value?.jumpTo;
  if (to) pickTab(to);
}
function pickDoor(d: Door) {
  if (tab.value !== 'ports') pickTab('ports');
  openDoor.value = d;
}
function pickMark(id: string) {
  openMark.value = id;
  openHour.value = null;
}
function onNo() {
  const { mark } = login.value;
  if (mark) {
    openMark.value = mark.id;
    sayNotOurs(mark.id);
  }
}

// ---- the findings in words ----

/** Whether the open scene says everything a row says. */
function inScene(r: Row): boolean {
  if (drawn.value === 'ports') return atDoors(doors.value, r);
  if (drawn.value === 'logins') {
    // A sign of a break-in stays in the list too: how to look into it is told there.
    const its = new Map(onWall.value.map((m) => [m.finding.facts, m.kind]));
    return r.findings.every((f) => ['ask', 'no'].includes(its.get(f.facts) ?? ''));
  }
  return drawn.value === 'containers' && standsFor(reach.value!, r);
}
const shown = computed(() => (area.value ? rows.value.filter((r) => r.area === area.value) : []));
/** The large words of a tab without a drawing. */
const plain = computed(() =>
  answer.value && area.value && !drawn.value && !loadingRuns.value
    ? plainOf(s.value, answer.value, area.value, rows.value)
    : null,
);
const listed = computed(() =>
  shown.value.filter((r) => r !== plain.value?.row && !(drawn.value && inScene(r))),
);
const unseen = computed(() =>
  answer.value && area.value ? unseenOf(s.value, answer.value, area.value) : [],
);
const everything = computed(() =>
  answer.value && area.value ? everythingIn(s.value, answer.value, area.value, tries.value) : [],
);
/** From the sentence on top to its finding: its tab, and its row or its place in the scene. */
async function show(id: string) {
  const row = rows.value.find((r) => r.id === id);
  if (!row) return;
  pickTab(row.area as Tab);
  openRow.value = id;
  openDoor.value = doors.value.find((d) => d.why === id) ?? null;
  openMark.value =
    marks.value.find((m) => row.findings.some((f) => f.facts === m.finding.facts))?.id ?? null;
  await nextTick();
  const el = [...(root.value?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find(
    (x) => x.dataset.row === id,
  );
  el?.querySelector<HTMLElement>('[data-testid="security-fix"]')?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'center', behavior: motion.value === 'off' ? 'auto' : 'smooth' });
}

// ---- an attack (ADR-357) ----

type Attacked = SecurityAnswer & { incident: SecurityIncident };
const attacked = computed(() => (answer.value?.incident ? (answer.value as Attacked) : null));
const attackCard = ref<InstanceType<typeof SecurityAttack> | null>(null);
/** A part of the attack in the open area that was stopped: it has no row of its own. */
const still = computed(() => {
  const its = answer.value && area.value ? stillOf(answer.value).get(area.value) : undefined;
  return its ?? null;
});
const menu = useAttackStore();
// While an attack is on, its card sets the menu's number.
watch(answer, (a) => {
  if (a && !a.incident && cluster.value) menu.set(cluster.value.id, 0);
});
watch(attacked, (its, before) => {
  if (its && !before) {
    paused.value = false;
    openRow.value = null;
  }
});
const { part, on: pro, known } = usePro();
const past = computed(() => part('security-past'));

async function markStep(step: string, done: boolean) {
  await change('/security/incident/steps', { step, done }, 'attack.toast.step');
}
async function itWasUs() {
  const id = cluster.value?.id;
  const got = await change('/security/incident/ours', {});
  if (!got) return;
  said('attack.toast.ours', got.ids, id);
  // The whole card is gone with its button.
  await nextTick();
  headlineAt.value?.focus({ preventScroll: true });
}
/** "Yes, it's ours" of one step: what it is about leaves the attack. */
async function stepIsOurs(step: StoryStep) {
  const id = cluster.value?.id;
  const its = new Set(step.items);
  const findings = attacked.value?.incident.items.flatMap((i) =>
    i.finding && its.has(i.id) ? [i.finding] : [],
  );
  if (!findings?.length) return;
  const got = await change('/security/ours', { findings, how: 'ours' }, 'attack.toast.step');
  if (got) said('answers.toast.ours', got.ids, id);
}

// ---- "Yes, it's ours" (ADR-352) ----

const toast = useToastStore();
const list = ref<HTMLElement | null>(null);
/** One answer at a time: the list is another one after it. */
const busy = ref(false);

/** `refused`: what a 409 means; without another word there is no room for more answers. */
async function change(
  path: string,
  body: Record<string, unknown>,
  refused = 'answers.full',
  id = cluster.value?.id,
): Promise<{ ids: string[] } | null> {
  if (!id || busy.value) return null;
  busy.value = true;
  try {
    const got = await api<{ ids: string[] } | undefined>(path, {
      method: 'POST',
      body: { cluster: id, ...body },
    });
    await load();
    return got ?? { ids: [] };
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    const gone = status === 404 && path.startsWith('/security/incident');
    const why = status === 409 ? refused : gone ? 'attack.toast.gone' : 'answers.failed';
    toast.show(t(`security.${why}`), 'warning');
    // Somebody else may have answered first, or the finding ended.
    await load();
    return null;
  } finally {
    busy.value = false;
  }
}
async function say(findings: Row['findings'], how: AnswerHow) {
  const kind = how === 'done' ? how : answersOf(findings)?.kind;
  const ids = (findings as SecurityAnswer['findings']).map((f) => f.id);
  const id = cluster.value?.id;
  const got = await change('/security/ours', { findings: ids, how });
  if (!got || !kind) return;
  openRow.value = null;
  if (ids.includes(notOurs.value ?? '')) sayNotOurs(null);
  // The button that was pressed is gone with its row.
  list.value?.focus({ preventScroll: true });
  said(`answers.toast.${kind}`, got.ids, id);
}
/** The note stays while another cluster is picked: Undo is for the one it was said of. */
const said = (key: string, ids: string[], of: string | undefined) =>
  toast.show(t(`security.${key}`), 'info', {
    label: t('security.answers.undo'),
    run: () => takeBack(ids, of),
  });
async function takeBack(ids: string[], of = cluster.value?.id) {
  if (await change('/security/ours/undo', { ids }, undefined, of))
    toast.show(t('security.answers.undone'));
}

const DOT: Record<Mood, string> = {
  bad: 'bg-page-red text-page-red',
  warn: 'bg-page-amber text-page-amber',
  ok: 'bg-page-green text-page-green',
  calm: 'bg-page-muted text-page-muted',
};
const CTA =
  'min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text';

/** The visits' own errors don't matter here: the page stands without its lights. */
const refreshVisits = () =>
  loadVisits()
    .catch(() => undefined)
    .finally(() => (visited.value = true));
async function load() {
  await page.load();
  if (paused.value) return;
  const tried = page.data.value?.tried ?? null;
  if (tries.value && tried && tried.total > tries.value.total) rose.value++;
  tries.value = tried;
  now.value = Date.now();
}
const poll = usePolling(async () => {
  await load();
  await Promise.all([refreshVisits(), refreshRuns()]);
}, WINDOW_S * 1000);

watch(
  () => clusters.selectedId,
  async (_, was) => {
    if (!was) return; // the first selection: the page is loading it already
    // What stands here is another cluster's: the skeleton, and an error if this one can't be had.
    page.data.value = undefined;
    page.loaded.value = false;
    page.error.value = undefined;
    paused.value = updating.value = visited.value = runsFailed.value = allDoors.value = false;
    visits.value = tries.value = runs.value = null;
    rose.value = 0;
    pickTab('now');
    await load();
    await refreshVisits();
  },
);
// An attack takes "Right now" away, and gives it back when it ends.
watch(tabs, (list) => {
  if (list.length && !list.some((x) => x.tab === tab.value)) pickTab(list[0]!.tab);
});
watch(paused, (p) => {
  if (!p) void load().then(refreshVisits);
});
let ticking: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  poll.start();
  ticking = setInterval(() => {
    if (!paused.value) now.value = Date.now();
  }, 5000);
  await load();
  await refreshVisits();
});
onBeforeUnmount(() => clearInterval(ticking));
</script>

<template>
  <div
    ref="root"
    class="mx-auto flex w-full max-w-[1192px] flex-col text-page-text"
    :data-size="size"
    data-testid="security-page"
  >
    <ErrorState
      v-if="page.error.value"
      :inline="page.loaded.value"
      :class="page.loaded.value ? 'mb-4' : ''"
      :message="
        stale
          ? $t('security.stale', { time: momentWords(new Date(loadedAt).toISOString(), now) })
          : $t('security.error')
      "
      :retrying="page.loading.value"
      @retry="load"
    />
    <div
      v-if="page.skeleton.value"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="security-skeleton"
    >
      <Skeleton shape="rect" class="h-[720px] w-full rounded-[28px]" />
    </div>
    <EmptyState
      v-else-if="page.loaded.value && !cluster"
      :icon="Shield"
      :title="$t('security.empty.title')"
      :description="$t('security.empty.description')"
      :action-label="$t('empty.connectCluster')"
      action-to="/settings"
    />

    <EmptyState
      v-else-if="waiting && cluster"
      :icon="Hourglass"
      :title="$t(cluster.kind === 'server' ? 'kube.waiting.server.title' : 'kube.waiting.title')"
      :description="
        $t(
          cluster.kind === 'server'
            ? 'kube.waiting.server.description'
            : 'kube.waiting.description',
        )
      "
      :action-label="$t('kube.waiting.action')"
      :action-to="
        auth.isCloud ? `/onboarding?id=${cluster.id}` : `/settings/clusters/${cluster.id}`
      "
      data-testid="security-waiting"
    />

    <template v-else-if="answer && cluster">
      <SecurityAttack
        v-if="attacked"
        ref="attackCard"
        :key="attacked.incident.id"
        :cluster="cluster"
        :answer="attacked"
        :s="s"
        :now="now"
        :motion="motion"
        :can="auth.canManage"
        :busy="busy"
        :stale="stale"
        :refresh="load"
        @mark="markStep"
        @mine="stepIsOurs"
        @ours="itWasUs"
      />
      <section
        v-if="top || looked"
        :class="[
          'overflow-hidden rounded-[28px] bg-page-panel shadow-page-panel',
          attacked ? 'mt-6' : '',
        ]"
        :aria-label="top?.title ?? $t('security.checks.title')"
        :data-size="size"
        data-testid="security-card"
      >
        <div
          v-if="top"
          class="head"
          :class="{ acts: top.row || allOld }"
          data-testid="security-top"
          :data-mood="top.mood"
        >
          <span
            :class="['beat size-4 flex-none rounded-full', DOT[top.mood]]"
            :data-motion="motion"
            aria-hidden="true"
          />
          <div class="its">
            <h2 ref="headlineAt" tabindex="-1" class="title" data-testid="security-headline">
              <WholeWords :text="top.title" :most="12" />
            </h2>
            <p class="line" data-testid="security-line">{{ top.line }}</p>
          </div>
          <button
            v-if="top.row"
            type="button"
            :class="CTA"
            data-testid="security-go"
            @click="show(top.row)"
          >
            {{ $t('security.top.do') }}
          </button>
          <button
            v-else-if="allOld"
            type="button"
            :class="CTA"
            data-testid="security-update-top"
            @click="updating = true"
          >
            {{ $t('security.update') }}
          </button>
        </div>

        <template v-if="looked">
          <SecurityTabs :tabs="tabs" :open="tab" :size="size" :shape="shape" @pick="pickTab" />
          <div
            id="sec-panel"
            role="tabpanel"
            :aria-labelledby="`sec-tab-${tab}`"
            tabindex="-1"
            class="outline-none"
            data-testid="security-panel"
          >
            <div
              v-if="drawn"
              class="stage"
              :data-orb="drawn === 'now' && shape === 'mid' ? shape : undefined"
              data-testid="security-stage"
            >
              <SecurityOrb
                v-if="drawn === 'now'"
                :scene="orb!"
                :lights="lightsSay(s, orb!)"
                :rest="belowOrb(s, orb!)"
                :breached="!!stranger"
                :motion="motion"
                :size="size"
                :shape="shape"
                @pick="pickDoor"
              >
                <template #head>{{
                  $t(stranger ? 'security.scene.orb.gotPast' : 'security.scene.orb.head')
                }}</template>
              </SecurityOrb>
              <SceneDoors
                v-else-if="drawn === 'ports'"
                :doors="doors"
                :open="activeDoor"
                :all="allDoors"
                :motion="motion"
                :size="size"
                :shape="shape"
                @pick="pickDoor"
                @more="allDoors = !allDoors"
              >
                <template #head>{{ doorHead(s, doors) }}</template>
              </SceneDoors>
              <SceneLogins
                v-else-if="drawn === 'logins'"
                :wall="wall"
                :marks="onWall"
                :mark="login.mark?.id ?? null"
                :hour="login.hour ?? null"
                :rose="rose"
                :motion="motion"
                :size="size"
                :shape="shape"
                @mark="pickMark"
                @hour="openHour = $event"
              >
                <template #head>{{ wallHead(s, wall, tries, marks) }}</template>
              </SceneLogins>
              <SceneReach
                v-else-if="activeCell"
                :scene="reach!"
                :looked="runs!.looked"
                :s="s"
                :open="activeCell"
                :motion="motion"
                :size="size"
                :shape="shape"
                @pick="pickCell"
              />
              <SceneSide
                v-if="detail"
                :detail="detail"
                :s="s"
                :can="auth.canManage"
                :busy="busy"
                :paused="paused"
                :still="motion === 'off'"
                :size="size"
                @answer="say"
                @jump="onJump"
                @pause="paused = !paused"
                @no="onNo"
                @undo="sayNotOurs(null)"
                @show="attackCard?.show($event)"
              />
            </div>
            <p v-else-if="loadingRuns" class="wait" role="status" data-testid="scene-loading">
              {{ $t('security.scene.containers.loading') }}
            </p>
            <ScenePlain
              v-else-if="plain"
              :key="tab"
              :plain="plain"
              :icon="TAB_ICON[tab]"
              :size="size"
            >
              <SecurityRow
                v-if="plain.row"
                :row="plain.row"
                :s="s"
                :open="openRow === plain.row.id"
                :can="auth.canManage"
                :busy="busy"
                bare
                @toggle="openRow = openRow === plain.row.id ? null : plain.row.id"
                @answer="say"
                @show="attackCard?.show($event)"
              />
              <p v-if="tab === 'containers' && runsFailed" class="mt-3 text-[15px] text-page-muted">
                {{ $t('security.scene.containers.failed') }}
                <button
                  type="button"
                  class="min-h-11 px-1 font-semibold text-page-body underline"
                  data-testid="scene-retry"
                  @click="loadRuns"
                >
                  {{ $t('security.scene.containers.retry') }}
                </button>
              </p>
            </ScenePlain>

            <!-- What a drawing can't say is a row under it, in the same card. -->
            <div v-if="area" ref="list" tabindex="-1" class="below" data-testid="security-list">
              <ul v-if="listed.length" class="part">
                <SecurityRow
                  v-for="r in listed"
                  :key="r.id"
                  :row="r"
                  :s="s"
                  :open="openRow === r.id"
                  :can="auth.canManage"
                  :busy="busy"
                  @toggle="openRow = openRow === r.id ? null : r.id"
                  @answer="say"
                  @show="attackCard?.show($event)"
                />
              </ul>
              <div
                v-if="still"
                class="part flex flex-wrap items-center gap-x-4.5 gap-y-2.5 py-4"
                data-testid="security-still"
              >
                <span class="size-3 flex-none rounded-full bg-page-blue" aria-hidden="true" />
                <p class="min-w-0 flex-[1_1_320px] text-[18px] leading-snug font-[680]">
                  {{ $t('security.attack.still') }}
                </p>
                <button
                  type="button"
                  class="min-h-11.5 rounded-full bg-page-pill px-5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
                  @click="attackCard?.show(still)"
                >
                  {{ $t('security.attack.show') }}
                </button>
              </div>
              <ul v-if="unseen.length" class="part">
                <li
                  v-for="u in unseen"
                  :key="u.id"
                  class="flex flex-wrap items-center gap-x-4.5 gap-y-2.5 border-t border-page-hairline py-4 first:border-t-0"
                  data-testid="security-unseen"
                >
                  <span
                    class="size-3 flex-none rounded-full border-2 border-page-muted"
                    aria-hidden="true"
                  />
                  <div class="min-w-0 flex-[1_1_320px]">
                    <h3 class="text-[18px] leading-snug font-[680] tracking-[-0.015em]">
                      {{ u.title }}
                    </h3>
                    <p class="text-16 leading-normal [overflow-wrap:anywhere] text-page-muted">
                      {{ u.line }}
                    </p>
                    <details v-if="u.checks.length > 3 && !u.whole" class="group">
                      <summary
                        class="inline-flex min-h-11 cursor-pointer items-center text-[15px] font-semibold text-page-body hover:underline"
                      >
                        {{ $t('security.unseen.which') }}
                      </summary>
                      <ul class="list-disc pb-1 pl-5 text-[15px] leading-relaxed text-page-muted">
                        <li v-for="c in u.checks" :key="c">{{ c }}</li>
                      </ul>
                    </details>
                  </div>
                  <button
                    v-if="u.why === 'old-agent'"
                    type="button"
                    class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
                    data-testid="security-update"
                    @click="updating = true"
                  >
                    {{ $t('security.update') }}
                  </button>
                </li>
              </ul>
              <SecurityOurs
                v-if="answer.ours && area"
                :key="area"
                class="part"
                :cluster-id="cluster.id"
                :answer="answer"
                :area="area"
                :s="s"
                :now="now"
                :can="auth.canManage"
                :busy="busy"
                @undo="takeBack($event)"
              />
              <details :key="area" class="every" data-testid="security-rest">
                <summary>
                  {{
                    $t('security.everything', { area: tabs.find((x) => x.tab === tab)?.name ?? '' })
                  }}
                </summary>
                <ul>
                  <li v-for="c in everything" :key="c.code">
                    {{ c.name }}<span v-if="c.state" class="text-page-muted">: {{ c.state }}</span>
                  </li>
                </ul>
                <p class="flex flex-wrap items-center gap-x-4 pb-2 text-14 text-page-muted">
                  <span v-if="answer.lookedAt">{{
                    $t('security.looked', { time: momentWords(answer.lookedAt, now) })
                  }}</span>
                  <a
                    :href="LINKS.securityChecks"
                    target="_blank"
                    rel="noopener"
                    class="inline-flex min-h-11 items-center font-semibold text-page-body hover:underline"
                    >{{ $t('security.docs') }} →</a
                  >
                </p>
              </details>
            </div>
          </div>
        </template>
      </section>

      <template v-if="answer.past">
        <component
          :is="past"
          v-if="past"
          :cluster="cluster"
          :side="answer.side"
          :count="answer.past"
          :s="s"
          :now="now"
        />
        <SecurityPast v-else-if="known && !pro" :count="answer.past" :more="!!attacked" />
      </template>

      <AgentUpdateDialog v-if="updating" v-model:open="updating" :cluster-id="cluster.id" />
    </template>
  </div>
</template>

<style scoped>
/* A phone's card is a little wider than the app's other pages, as drawn. */
@media (max-width: 767px) {
  [data-testid='security-page'] {
    width: calc(100% + 8px);
    margin-inline: -4px;
  }
}
.head {
  display: flex;
  align-items: center;
  gap: 14px 24px;
  padding: 28px 28px 20px 32px;
}
.its {
  min-width: 0;
}
.acts {
  flex-wrap: wrap;
}
.acts .its {
  flex: 1 1 200px;
}
.title {
  font-size: 34px;
  line-height: 1.12;
  font-weight: 750;
  letter-spacing: -0.035em;
  text-wrap: balance;
  overflow-wrap: anywhere;
  outline: none;
}
.line {
  margin-top: 6px;
  font-size: 17px;
  line-height: 1.5;
  color: var(--page-muted);
  overflow-wrap: anywhere;
}
.stage {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 20px;
  padding: 20px;
}
.wait {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 430px;
  padding: 20px;
  font-size: 16px;
  color: var(--page-muted);
}
.below {
  padding: 0 32px 22px;
  outline: none;
}
.part {
  border-top: 1px solid var(--page-hairline);
}
.every summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  font-size: 15px;
  line-height: 1.5;
  font-weight: 600;
  color: var(--page-muted);
  cursor: pointer;
}
.every summary:hover {
  color: var(--page-text);
}
.every summary:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
  border-radius: 8px;
}
.every ul {
  columns: 2 300px;
  margin: 4px 0 8px;
  padding-left: 20px;
  list-style: disc;
  font-size: 15px;
  line-height: 1.9;
  color: var(--page-body);
}
[data-size='middle'] .stage {
  flex-wrap: nowrap;
  gap: 14px;
  padding: 16px;
}
/* A tablet: the sphere beside its box, and the ports' labels below both. */
[data-size='middle'] .stage[data-orb] {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 270px;
  gap: 8px 14px;
}
.stage[data-orb] > aside {
  grid-area: 1 / 2 / 3 / 3;
}
[data-size='narrow'] .head {
  gap: 14px 16px;
  padding: 22px 18px 16px;
}
[data-size='narrow'] .title {
  font-size: 27px;
}
[data-size='narrow'] .stage {
  padding: 10px;
}
[data-size='narrow'] .below {
  padding: 0 18px 22px;
}
[data-size='narrow'] .every {
  padding: 0 14px;
}
.beat {
  animation: beat 1.8s ease-out infinite;
}
.beat[data-motion='paused'] {
  animation-play-state: paused;
}
.beat[data-motion='off'] {
  animation: none;
}
@keyframes beat {
  0% {
    box-shadow: 0 0 0 0 currentColor;
  }
  70%,
  100% {
    box-shadow: 0 0 0 14px transparent;
  }
}
</style>
