<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type {
  SecurityAnswer,
  SecurityIncident,
  SecurityTries,
  SecurityVisits,
} from '@watchlog/api-types';
import { couldLook, type SecurityArea, type StoryStep } from '@watchlog/security-words';
import {
  Boxes,
  ChevronDown,
  DoorOpen,
  FileText,
  Globe,
  Hourglass,
  KeyRound,
  Radio,
  RefreshCw,
  Shield,
  SquareTerminal,
} from '@lucide/vue';
import {
  computed,
  type Component,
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
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useMotion, type Motion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { usePro } from '@/composables/usePro';
import { LINKS } from '@/lib/links';
import {
  answersOf,
  headline,
  momentWords,
  restOf,
  rowsFor,
  speaker,
  stillOf,
  tilesOf,
  unbroken,
  tooOld,
  unseenOf,
  WINDOW_S,
  type AnswerHow,
  type Mood,
  type Row,
} from '@/lib/security';
import {
  doorDetail,
  doorHead,
  doorsOf,
  hourDetail,
  loginDetail,
  marksOf,
  orbDetail,
  orbScene,
  reachDetail,
  reachOf,
  SCENE_TABS,
  wallHead,
  wallOf,
  type Breach,
  type SceneDetail,
  type Tab,
  type VisitCounts,
} from '@/lib/securityScenes';
import { useAttackStore } from '@/stores/attack';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useToastStore } from '@/stores/toast';

// The scenes draw only once their tab is opened, so nothing in them loads on a quiet page.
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

// Security (SPEC §4.20): whether somebody is inside a cluster or a fleet, what stands open there,
// who came by or was turned away, what changed, and what helps. It only says what an agent saw;
// where one couldn't look, that is a row of its own and never "All fine", and then the page
// doesn't say that nobody got in. While an attack is on, it is the page (ADR-357).
const { t } = useI18n();
const clusters = useClustersStore();
const root = ref<Element | null>(null);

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
/** One sentence on top; while an attack is on, the attack stands there instead. */
const top = computed(() => {
  if (!answer.value || answer.value.incident) return null;
  const its = headline(s.value, answer.value, rows.value, tries.value);
  return { ...its, mood: calm(its.mood) };
});
const headlineAt = ref<HTMLElement | null>(null);
const looked = computed(() => !!answer.value && couldLook(answer.value));
const visits = shallowRef<SecurityVisits | null>(null);
// ---- who comes by: the visits answer, asked as often as its window is long. The sphere and the
//      doors read its counts; a scene draws nothing until its tab is opened (ADR-359). ----

const paused = ref(false);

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

// ---- the tabs and their scenes (ADR-359) ----

/** "Right now" first, then the seven areas. A plain tab lists its findings; a scene draws them. */
const tab = ref<Tab>('now');
const openRow = ref<string | null>(null);
const updating = ref(false);
const plainTab = computed(() => !SCENE_TABS.has(tab.value));
// Every tab but "Right now" scopes the page to its own area, so a scene's list and its
// "couldn't look" lines show that area's findings only — never another area's (ADR-359).
const area = computed<SecurityArea | null>(() =>
  tab.value === 'now' ? null : (tab.value as SecurityArea),
);
/** The icon on each tab; the scene tabs come first, in this order. */
const TAB_ICON: Record<Tab, Component> = {
  now: Radio,
  ports: DoorOpen,
  logins: KeyRound,
  containers: Boxes,
  programs: SquareTerminal,
  changes: FileText,
  network: Globe,
  updates: RefreshCw,
};
const SCENE_ORDER: Tab[] = ['ports', 'logins', 'containers'];
const tiles = computed(() =>
  answer.value
    ? tilesOf(s.value, answer.value, rows.value).map((x) => ({ ...x, mood: calm(x.mood) }))
    : [],
);
/** The tabs: "Right now", then the scene tabs (ports, logins, containers), then the plain areas.
 *  While an attack is on there is no sphere, so "Right now" drops away. */
const tabs = computed(() => {
  const scene: typeof tiles.value = [];
  const plain: typeof tiles.value = [];
  for (const x of tiles.value) (SCENE_ORDER.includes(x.area as Tab) ? scene : plain).push(x);
  scene.sort((a, b) => SCENE_ORDER.indexOf(a.area as Tab) - SCENE_ORDER.indexOf(b.area as Tab));
  return [
    ...(attacked.value
      ? []
      : [
          {
            tab: 'now' as Tab,
            name: t('security.scene.now'),
            say: nowSay.value,
            mood: nowMood.value,
          },
        ]),
    ...[...scene, ...plain].map((x) => ({
      tab: x.area as Tab,
      name: x.name,
      say: x.say,
      mood: x.mood,
    })),
  ];
});
const shown = computed(() => rows.value.filter((r) => !area.value || r.area === area.value));
const unseen = computed(() => (answer.value ? unseenOf(s.value, answer.value, area.value) : []));
const rest = computed(() =>
  answer.value ? restOf(s.value, answer.value, area.value, tries.value) : null,
);
/** The agents are too old to look for a break-in: the button is on top then. */
const allOld = computed(() => !!answer.value && tooOld(answer.value));

// What each scene draws, from what the backend already has.
const visitCounts = computed<VisitCounts>(() =>
  Object.fromEntries(
    (visits.value?.lanes ?? []).map((v) => [v.id, { public: v.public, private: v.private }]),
  ),
);
/** Doors the person just closed (green, not grey), and doors whose fix was copied (watched). */
const done = ref<Set<string>>(new Set());
const working = ref<Set<string>>(new Set());
const allDoors = ref(false);
const doors = computed(() =>
  answer.value ? doorsOf(s.value, answer.value, tries.value, visitCounts.value, done.value) : [],
);
const wall = computed(() =>
  wallOf(s.value, tries.value?.hours ?? new Array<number | null>(24).fill(null), now.value),
);
const marks = computed(() => (answer.value ? marksOf(s.value, answer.value, now.value) : []));
const orb = computed(() =>
  answer.value ? orbScene(s.value, answer.value, doors.value, visitCounts.value) : null,
);
const reach = computed(() => (answer.value ? reachOf(s.value, answer.value) : null));
const totalVisits = computed(() =>
  Object.values(visitCounts.value).reduce((n, v) => n + v.public + v.private, 0),
);
const nowSay = computed(() =>
  totalVisits.value
    ? s.value.page('scene.nowTab.visits', { n: totalVisits.value }, totalVisits.value)
    : s.value.page(orb.value?.counting ? 'scene.nowTab.quiet' : 'scene.nowTab.blind'),
);
const nowMood = computed<Mood>(() => (breach.value ? 'bad' : calm(top.value?.mood ?? 'ok')));

/** The pressed thing in the open scene. */
const openDoor = ref<string | null>(null);
const openMark = ref<string | null>(null);
const openHour = ref<number | null>(null);
const openCell = ref<string | null>(null);
/** "No, that wasn't us": a client-side state that shows the login's lock command. */
const breach = ref<Breach | null>(null);
const activeDoor = computed(
  () =>
    doors.value.find((d) => d.id === openDoor.value) ??
    doors.value.find((d) => d.kind === 'fix') ??
    doors.value[0] ??
    null,
);
const activeMark = computed(() => marks.value.find((m) => m.id === openMark.value) ?? null);
const activeCell = computed(() => {
  const all = reach.value ? [...reach.value.cells, ...reach.value.overflow] : [];
  return all.find((c) => c.id === openCell.value) ?? all[0] ?? null;
});
const wallHeadText = computed(() => wallHead(s.value, wall.value, marks.value));
const doorHeadText = computed(() => doorHead(s.value, doors.value));

/** The side box for the open scene and what is pressed in it. */
const detail = computed<SceneDetail | null>(() => {
  const a = answer.value;
  if (!a) return null;
  if (tab.value === 'now')
    return orbDetail(s.value, a, doors.value, tries.value, visitCounts.value, breach.value);
  if (tab.value === 'ports')
    return activeDoor.value ? doorDetail(s.value, activeDoor.value, rows.value) : null;
  if (tab.value === 'logins') {
    if (breach.value?.row) return redDetail(breach.value);
    if (activeMark.value) return loginDetail(s.value, activeMark.value, rows.value);
    if (openHour.value !== null)
      return hourDetail(s.value, openHour.value, wall.value.hours, now.value);
    const first = marks.value.find((m) => m.kind === 'ask') ?? marks.value[0];
    return first ? loginDetail(s.value, first, rows.value) : null;
  }
  if (tab.value === 'containers')
    return activeCell.value ? reachDetail(s.value, activeCell.value, rows.value) : null;
  return null;
});
/** The red state's side box: the finding's own first command, and a way to take the answer back. */
function redDetail(b: Breach): SceneDetail {
  return {
    head: s.value.page('scene.logins.redHead'),
    say: s.value.page('scene.logins.redSay', { who: b.who, time: momentWords(b.at, now.value) }),
    rows: [],
    ...(b.row ? { row: b.row } : {}),
    ask: s.value.page('scene.side.howLock'),
  };
}

function pickTab(x: Tab) {
  tab.value = x;
  openRow.value = openDoor.value = openMark.value = openCell.value = null;
  openHour.value = null;
}
const pickDoor = (id: string) => (openDoor.value = id);
const pickCell = (id: string) => (openCell.value = id);
function pickMark(id: string) {
  openMark.value = id;
  openHour.value = null;
  breach.value = null;
}
function pickHour(i: number) {
  openHour.value = i;
  openMark.value = null;
}
/** A command was copied in a door's side box: watch that door until its finding is gone. */
function onWork() {
  if (tab.value === 'ports' && activeDoor.value)
    working.value = new Set(working.value).add(activeDoor.value.id);
}
// A watched door whose finding is gone turns green and stays so until the page is left.
watch(doors, (ds) => {
  if (!working.value.size) return;
  const by = new Map(ds.map((d) => [d.id, d]));
  for (const id of [...working.value]) {
    const d = by.get(id);
    if (d && d.kind !== 'fix') {
      done.value = new Set(done.value).add(id);
      working.value.delete(id);
    }
  }
});
function onJump() {
  const to = detail.value?.jumpTo;
  if (to) pickTab(to);
}
/** "No, that wasn't us": there is no server answer for this, so it stays on this page. */
function onNo() {
  const f = activeMark.value?.finding;
  if (!f) return;
  const row = rows.value.find((r) => r.findings.includes(f));
  breach.value = {
    who: String(f.facts.user ?? ''),
    node: String(f.facts.node ?? ''),
    at: String(f.facts.at ?? ''),
    ...(row ? { row } : {}),
  };
  toast.show(t('security.scene.logins.redToast'), 'warning', {
    label: t('security.answers.undo'),
    run: () => {
      breach.value = null;
    },
  });
}
/** From the sentence on top to its finding: switch to its tab and open it. */
async function show(id: string) {
  const row = rows.value.find((r) => r.id === id);
  const toTab = (row?.area ?? 'now') as Tab;
  pickTab(toTab);
  // A sign of a break-in is a row even on a scene tab; open it, and also the scene's own thing.
  openRow.value = id;
  if (toTab === 'ports') openDoor.value = doors.value.find((d) => d.why === id)?.id ?? null;
  else if (toTab === 'logins')
    openMark.value =
      marks.value.find((m) => !!m.finding && !!row?.findings.includes(m.finding))?.id ?? null;
  else if (toTab === 'containers')
    openCell.value =
      [...(reach.value?.cells ?? []), ...(reach.value?.overflow ?? [])].find(
        (c) => !!row?.findings.includes(c.finding),
      )?.id ?? null;
  await nextTick();
  const el = [...(root.value?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find(
    (x) => x.dataset.row === id,
  );
  el?.querySelector<HTMLElement>('[data-testid="security-fix"]')?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'start', behavior: motion.value === 'off' ? 'auto' : 'smooth' });
}
/** A hole pressed on the sphere jumps to its door. */
function pickDoorFromOrb(laneId: string) {
  pickTab('ports');
  openDoor.value = laneId;
}
/** Left/Right walk the tab bar, as a tablist should. */
function onTabKey(e: KeyboardEvent, i: number) {
  if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const n = tabs.value.length;
  const j =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? n - 1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? (i + 1) % n
          : (i - 1 + n) % n;
  const to = tabs.value[j];
  if (!to) return;
  pickTab(to.tab);
  const bar = (e.currentTarget as HTMLElement).parentElement;
  void nextTick(() => bar?.querySelectorAll<HTMLElement>('[role="tab"]')[j]?.focus());
}
/** Whether the open scene already draws a row's finding (a door, a login mark, a hexagon). */
function drawnByScene(r: Row): boolean {
  if (tab.value === 'ports') return doors.value.some((d) => d.why === r.id);
  if (tab.value === 'logins')
    return marks.value.some((m) => !!m.finding && r.findings.includes(m.finding));
  if (tab.value === 'containers')
    return [...(reach.value?.cells ?? []), ...(reach.value?.overflow ?? [])].some((c) =>
      r.findings.includes(c.finding),
    );
  return false;
}
/** The findings shown as rows under a tab. A plain tab lists them all; a scene lists only what it
 *  doesn't draw itself (a sign of a break-in, a login to limit, an image we don't know), so every
 *  finding is reachable in words and nothing a scene can't draw is quietly dropped. "Right now" is
 *  the whole-page overview and lists none. */
const panelRows = computed(() =>
  plainTab.value
    ? shown.value
    : tab.value === 'now'
      ? []
      : shown.value.filter((r) => !drawnByScene(r)),
);
const listRows = computed(() => panelRows.value.length);
/** Whether the words-and-checks panel has anything to show under the open tab. */
const hasList = computed(() => {
  if (plainTab.value) return true;
  return (
    listRows.value > 0 ||
    unseen.value.length > 0 ||
    (rest.value?.list.length ?? 0) > 0 ||
    (!!answer.value?.ours && (!area.value || !!attacked.value)) ||
    !!still.value
  );
});

// ---- an attack (ADR-357) ----

type Attacked = SecurityAnswer & { incident: SecurityIncident };
const attacked = computed(() => (answer.value?.incident ? (answer.value as Attacked) : null));
const attackCard = ref<InstanceType<typeof SecurityAttack> | null>(null);
/** A part of the attack in the picked area that was stopped: it has no row of its own. */
const still = computed(() => {
  const its = answer.value && area.value ? stillOf(answer.value).get(area.value) : undefined;
  return its ?? null;
});
// Keep the open tab real: an attack takes "Right now" away, and gives it back when it ends.
// (Declared after `attacked`, which `tabs` reads, so the first read here isn't in its dead zone.)
watch(tabs, (list) => {
  if (list.length && !list.some((x) => x.tab === tab.value)) tab.value = list[0]!.tab;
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
const INK: Record<Mood, string> = {
  bad: 'text-page-red-text',
  warn: 'text-page-amber-text',
  ok: 'text-page-green-text',
  calm: 'text-page-muted',
};
const TILE: Record<Mood, string> = {
  bad: 'bg-sec-red-tile',
  warn: 'bg-sec-amber-tile',
  ok: 'bg-page-panel shadow-page-panel',
  calm: 'bg-page-panel shadow-page-panel',
};

/** The visits' own errors don't matter here: the page stands without its dots. */
const refreshVisits = () => loadVisits().catch(() => undefined);
async function load() {
  await page.load();
  if (paused.value) return;
  tries.value = page.data.value?.tried ?? null;
  now.value = Date.now();
}
const poll = usePolling(async () => {
  await load();
  await refreshVisits();
}, WINDOW_S * 1000);

watch(
  () => clusters.selectedId,
  async (_, before) => {
    if (!before) return; // the first selection: the page is loading it already
    // What stands here is another cluster's: the skeleton, and an error if this one can't be had.
    page.data.value = undefined;
    page.loaded.value = false;
    page.error.value = undefined;
    paused.value = false;
    updating.value = false;
    visits.value = null;
    tries.value = null;
    tab.value = 'now';
    openRow.value = null;
    openDoor.value = null;
    openMark.value = null;
    openHour.value = null;
    openCell.value = null;
    breach.value = null;
    done.value = new Set();
    working.value = new Set();
    await load();
    await refreshVisits();
  },
);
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
      class="flex flex-col gap-10"
      role="status"
      :aria-label="$t('common.loading')"
      data-testid="security-skeleton"
    >
      <Skeleton shape="rect" class="h-[640px] w-full rounded-[28px]" />
      <div class="grid grid-cols-[repeat(auto-fit,minmax(148px,1fr))] gap-2.5">
        <Skeleton v-for="i in 3" :key="i" shape="rect" class="h-[126px] rounded-[22px]" />
      </div>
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
        v-else-if="top"
        class="overflow-hidden rounded-[28px] bg-page-panel shadow-page-panel"
        :aria-label="top.title"
      >
        <div
          class="flex flex-wrap items-center gap-x-6 gap-y-3.5 px-8 pt-7 pb-4.5 max-md:gap-x-4 max-md:px-4.5 max-md:pt-5.5"
          data-testid="security-top"
          :data-mood="top.mood"
        >
          <span
            :class="['beat size-4 flex-none rounded-full', DOT[top.mood]]"
            :data-motion="motion"
            aria-hidden="true"
          />
          <div class="min-w-0 flex-[1_1_300px]">
            <h2
              ref="headlineAt"
              tabindex="-1"
              class="text-[34px] leading-[1.12] font-[750] tracking-[-0.035em] text-balance outline-none max-md:text-[27px]"
              data-testid="security-headline"
            >
              {{ top.title }}
            </h2>
            <p
              class="mt-1 text-[17px] leading-normal [overflow-wrap:anywhere] text-page-muted"
              data-testid="security-line"
            >
              {{ top.line }}
            </p>
            <p
              v-if="top.note"
              class="mt-0.5 text-[15px] leading-normal [overflow-wrap:anywhere] text-page-muted"
              data-testid="security-note"
            >
              {{ top.note }}
            </p>
          </div>
          <button
            v-if="top.row"
            type="button"
            class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            data-testid="security-go"
            @click="show(top.row)"
          >
            {{ $t('security.top.do') }}
          </button>
          <button
            v-else-if="allOld"
            type="button"
            class="min-h-11.5 rounded-full bg-page-cta px-5 text-[15px] font-semibold text-page-on-cta hover:opacity-90 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
            data-testid="security-update-top"
            @click="updating = true"
          >
            {{ $t('security.update') }}
          </button>
        </div>
        <!-- The sphere, the lanes and the feed are now the "Right now" tab below. -->
      </section>

      <!-- The tiles are now tabs: "Right now" first, then an area each. During an attack the
           attack card stays on top and there is no sphere; the tabs sit below it (ADR-359). -->
      <section v-if="looked && rest" class="mt-9" :aria-label="$t('security.checks.title')">
        <h2 class="sr-only">{{ $t('security.scene.tabs') }}</h2>
        <div
          class="flex gap-2.5 overflow-x-auto pb-1 max-md:-mx-4.5 max-md:px-4.5"
          role="tablist"
          :aria-label="$t('security.scene.tabs')"
        >
          <button
            v-for="(x, i) in tabs"
            :id="`sec-tab-${x.tab}`"
            :key="x.tab"
            type="button"
            role="tab"
            :aria-selected="tab === x.tab ? 'true' : 'false'"
            aria-controls="sec-panel"
            :tabindex="tab === x.tab ? 0 : -1"
            :class="[
              'tab flex min-w-[150px] flex-none flex-col items-start gap-0.5 rounded-[18px] px-4 py-3 text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text',
              TILE[x.mood],
              tab === x.tab ? 'outline-2 outline-page-text' : 'opacity-[0.82] hover:opacity-100',
            ]"
            :data-tab="x.tab"
            :data-mood="x.mood"
            data-testid="security-tab"
            @click="pickTab(x.tab)"
            @keydown="onTabKey($event, i)"
          >
            <span class="flex items-center gap-2 text-16 font-[680] tracking-[-0.02em]">
              <component
                :is="TAB_ICON[x.tab]"
                class="size-[18px] flex-none text-page-muted"
                :stroke-width="2"
                aria-hidden="true"
              />
              {{ x.name }}
            </span>
            <span :class="['text-[14px] leading-snug font-[550]', INK[x.mood]]">{{
              unbroken(x.say)
            }}</span>
          </button>
        </div>

        <div
          id="sec-panel"
          role="tabpanel"
          :aria-labelledby="`sec-tab-${tab}`"
          tabindex="-1"
          class="mt-5 outline-none"
          data-testid="security-panel"
        >
          <!-- A scene tab: its drawing, and the side box of whatever is pressed in it. -->
          <div v-if="!plainTab" class="flex flex-wrap items-start gap-5">
            <div class="min-w-0 flex-[1_1_560px] max-md:flex-[1_1_100%]">
              <SecurityOrb
                v-if="tab === 'now' && orb"
                :scene="orb"
                :breached="!!breach"
                :motion="motion"
                @pick="pickDoorFromOrb"
              >
                <template #head>{{
                  breach ? $t('security.scene.orb.gotPast') : $t('security.scene.orb.head')
                }}</template>
              </SecurityOrb>
              <SceneDoors
                v-else-if="tab === 'ports'"
                :doors="doors"
                :open="openDoor"
                :all="allDoors"
                :motion="motion"
                @pick="pickDoor"
                @more="allDoors = !allDoors"
              >
                <template #head>{{ doorHeadText }}</template>
              </SceneDoors>
              <SceneLogins
                v-else-if="tab === 'logins'"
                :wall="wall"
                :marks="marks"
                :open="
                  openMark ? `mark:${openMark}` : openHour !== null ? `hour:${openHour}` : null
                "
                :motion="motion"
                @mark="pickMark"
                @hour="pickHour"
              >
                <template #head>{{ wallHeadText }}</template>
              </SceneLogins>
              <SceneReach
                v-else-if="tab === 'containers' && reach"
                :scene="reach"
                :s="s"
                :open="openCell"
                :motion="motion"
                @pick="pickCell"
              />
              <!-- A scene with no answer yet: the skeleton above already covers it. -->
              <p
                v-else
                class="rounded-[24px] bg-page-panel px-7 py-10 text-center text-16 text-page-muted shadow-page-panel"
              >
                {{ $t('security.scene.containers.soon') }}
              </p>
            </div>
            <SceneSide
              v-if="detail"
              :detail="detail"
              :s="s"
              :can="auth.canManage"
              :busy="busy"
              :still="motion === 'off' || paused"
              @answer="say"
              @work="onWork"
              @jump="onJump"
              @pause="paused = !paused"
              @no="onNo"
            />
          </div>

          <!-- The findings and checks in words: text is the truth beside any drawing, and
               where an agent could not look it says so here, never "all fine". -->
          <div
            v-if="hasList"
            ref="list"
            tabindex="-1"
            :class="[
              'rounded-[24px] bg-page-panel px-7 py-1.5 shadow-page-panel outline-none max-md:px-4.5',
              plainTab ? '' : 'mt-5',
            ]"
            data-testid="security-list"
          >
            <ul v-if="panelRows.length">
              <SecurityRow
                v-for="r in panelRows"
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
              :class="[
                'flex flex-wrap items-center gap-x-4.5 gap-y-2.5 py-4',
                listRows ? 'border-t border-page-hairline' : '',
              ]"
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
            <ul
              v-if="unseen.length"
              :class="listRows || still ? 'border-t border-page-hairline' : ''"
            >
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
            <details
              v-if="rest.list.length"
              :open="plainTab && !!area && !listRows && !unseen.length && !still"
              :class="listRows || unseen.length || still ? 'border-t border-page-hairline' : ''"
              class="group"
              data-testid="security-rest"
            >
              <summary
                class="flex min-h-14 cursor-pointer items-center gap-4.5 text-16 font-semibold text-page-green-text"
              >
                <span class="size-3 flex-none rounded-full bg-page-green" aria-hidden="true" />
                <span>
                  {{
                    [
                      ...(rest.fine
                        ? [
                            s.page(listRows || unseen.length || still ? 'rest.fine' : 'rest.all', {
                              n: rest.fine,
                            }),
                          ]
                        : []),
                      ...(rest.learning ? [s.page('rest.learning', { n: rest.learning })] : []),
                    ].join(', ')
                  }}
                </span>
                <ChevronDown
                  class="ml-auto size-5 flex-none text-page-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
                  aria-hidden="true"
                />
              </summary>
              <ul class="pb-4 pl-7.5 max-md:pl-0">
                <li
                  v-for="c in rest.list"
                  :key="c.code"
                  class="flex flex-wrap justify-between gap-x-4 border-t border-page-hairline py-2 text-[15px]"
                >
                  <span class="text-page-text">{{ c.name }}</span>
                  <span class="text-page-muted">{{ c.state }}</span>
                </li>
              </ul>
            </details>
            <SecurityOurs
              v-if="answer.ours && (!area || attacked)"
              :class="
                listRows || unseen.length || rest.list.length ? 'border-t border-page-hairline' : ''
              "
              :cluster-id="cluster.id"
              :answer="answer"
              :s="s"
              :now="now"
              :can="auth.canManage"
              :busy="busy"
              @undo="takeBack($event)"
            />
          </div>
        </div>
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

      <p class="mt-4 flex flex-wrap items-center gap-x-4 px-1 text-14 text-page-muted">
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
      <AgentUpdateDialog v-if="updating" v-model:open="updating" :cluster-id="cluster.id" />
    </template>
  </div>
</template>

<style scoped>
.beat {
  animation: beat 1.8s infinite;
}
.beat[data-motion='paused'] {
  animation-play-state: paused;
}
.beat[data-motion='off'] {
  animation: none;
}
@keyframes beat {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 45%, transparent);
  }
  100% {
    box-shadow: 0 0 0 14px transparent;
  }
}
.tile {
  transition: transform 0.18s ease;
}
.tile:hover {
  transform: translateY(-3px);
}
@media (prefers-reduced-motion: reduce) {
  .tile {
    transition: none;
  }
  .tile:hover {
    transform: none;
  }
}
</style>
