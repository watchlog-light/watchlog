<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecurityAnswer, SecurityIncident } from '@watchlog/api-types';
import {
  storyOf,
  type AttackItem,
  type StoryContext,
  type StoryStep,
} from '@watchlog/security-words';
import { Play } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useAttackCpu } from '@/composables/useAttackCpu';
import type { Motion } from '@/composables/useMotion';
import { usePolling } from '@/composables/usePolling';
import { usePro } from '@/composables/usePro';
import { useWidth } from '@/composables/useWidth';
import { busyNode, circleOfMoment, drawingOf, lastedWords, momentAt, windowOf } from '@/lib/attack';
import { clock } from '@/lib/problem-words';
import type { Speaker } from '@/lib/security';
import { useAttackStore } from '@/stores/attack';
import AttackFacts from './AttackFacts.vue';
import AttackGraph from './AttackGraph.vue';
import AttackOffer from './AttackOffer.vue';
import AttackRow from './AttackRow.vue';
import AttackSteps from './AttackSteps.vue';
import AttackTime from './AttackTime.vue';

// Someone is inside (ADR-357): what is going on, since when, the attack as a drawing, "Stop them"
// beside it, and the CPU as its time line. Everything here is a finding or was made from one; the
// story is told by the words package, as the message and MCP tell it. Pro adds the replay, which
// shows the same drawing as it was at another moment (`head`); the steps stay those of now.
const props = defineProps<{
  cluster: { id: string; name: string };
  answer: SecurityAnswer & { incident: SecurityIncident };
  s: Speaker;
  /** The page's clock. */
  now: number;
  motion: Motion;
  /** Whether this person may say that a step is done, or that it was them. */
  can: boolean;
  busy: boolean;
  /** The last look at the page failed: this is an older one. */
  stale: boolean;
  /** Asks for the page again. */
  refresh: () => Promise<unknown>;
}>();
const emit = defineEmits<{
  mark: [step: string, done: boolean];
  mine: [step: StoryStep];
  ours: [];
}>();

const items = computed(() => props.answer.incident.items as AttackItem[]);
const ctx = computed<StoryContext>(() => ({
  side: props.answer.side,
  name: props.cluster.name,
  marks: props.answer.incident.marks,
  told: props.answer.incident.openedAt,
}));
/** Where they are, as far as an agent still says it. */
const story = computed(() =>
  storyOf(items.value, {
    ...ctx.value,
    silent: props.answer.machines.filter((m) => m.blind === 'silent').map((m) => m.node),
  }),
);

// ---- the moment that is shown ----

/** Pro: a moment of the attack's past, in ms; null while the page shows now. */
const head = ref<number | null>(null);
const shown = computed(() =>
  head.value === null
    ? story.value
    : storyOf(items.value, { ...ctx.value, now: new Date(head.value).toISOString() }),
);
/** Not before WatchLog's last look, whatever the browser's clock says. */
const looked = computed(() => Date.parse(props.answer.lookedAt ?? '') || 0);
const span = computed(() => windowOf(story.value.began, Math.max(props.now, looked.value)));
const { part, on: pro, known } = usePro();
const replay = computed(() => part('security-replay'));
const scrub = computed(() => part('security-scrub'));
const offering = ref(false);
const offer = ref<HTMLElement | null>(null);
function later() {
  offering.value = false;
  offer.value?.focus();
}
const times = computed(() => story.value.moments.map((m) => Date.parse(m.at)));

const title = computed(() => {
  const then = head.value === null ? null : momentAt(story.value.moments, head.value);
  return props.s.say(then ? then.text : shown.value.title);
});
/** Counted every second while they are inside: how long matters most. */
const second = ref(Date.now());
let ticking: ReturnType<typeof setInterval> | undefined;
onMounted(() => (ticking = setInterval(() => (second.value = Date.now()), 1000)));
onBeforeUnmount(() => clearInterval(ticking));
const lasted = computed(() =>
  story.value.state === 'inside'
    ? props.s.page('attack.for', {
        time: lastedWords(
          props.s,
          Math.max(second.value, looked.value) - Date.parse(story.value.began),
        ),
      })
    : '',
);
const over = computed(() => ['out', 'stopped'].includes(shown.value.state));
/** Green only while it is known; before the attack nothing is wrong yet. */
const mood = computed(() =>
  shown.value.state === 'before' || (over.value && props.stale)
    ? 'calm'
    : over.value
      ? 'ok'
      : 'bad',
);
const DOT = {
  bad: 'bg-page-red text-page-red',
  ok: 'bg-page-green text-page-green',
  calm: 'bg-page-muted text-page-muted',
};
const around = computed(() => story.value.around.map((a) => props.s.say(a.title)).join(', '));

/** The menu counts it until they are locked out. */
const menu = useAttackStore();
watch(
  () => ['out', 'stopped'].includes(story.value.state),
  (calm) => menu.set(props.cluster.id, calm ? 0 : 1),
  { immediate: true },
);

// ---- a circle, or the steps ----

const picked = ref<string | null>(null);
const openStep = ref<string | null>(null);
const steps = ref<InstanceType<typeof AttackSteps> | null>(null);
const side = ref<HTMLElement | null>(null);
const mid = ref<HTMLElement | null>(null);
const root = ref<HTMLElement | null>(null);
const width = useWidth(mid);
/** The px a drawing needs so that a name fits under its circle, beside the steps' own. */
const room = computed(() => 380 + Math.max(500, 11_200 / drawingOf(story.value).gap));
/** The steps stand beside the drawing; where there is no room for both they come first. */
const beside = computed(() => width.value === 0 || width.value >= room.value);
const tall = computed(() => width.value > 0 && width.value < 640);
const circle = computed(
  () => [...shown.value.circles, ...shown.value.more].find((c) => c.id === picked.value) ?? null,
);
const all = ref(false);
const glide = () => (props.motion === 'off' ? ('auto' as const) : ('smooth' as const));

async function pick(id: string | null) {
  const before = picked.value;
  picked.value = id;
  await nextTick();
  // Going back leads to the circle; where the facts stand above the list, they come into view.
  if (!id && before) circleOf(before)?.focus({ preventScroll: true });
  if (beside.value) return;
  if (id) side.value?.scrollIntoView({ block: 'start', behavior: glide() });
  else if (before) circleOf(before)?.scrollIntoView({ block: 'center', behavior: glide() });
}
const circleOf = (id: string) =>
  [...(mid.value?.querySelectorAll<HTMLElement>('[data-testid="attack-circle"]') ?? [])].find(
    (el) => el.dataset.id === id,
  );
async function openAt(id: string) {
  picked.value = null;
  await nextTick();
  await steps.value?.show(id);
}
/** From a finding's row to its circle. */
async function show(item: string) {
  head.value = null;
  const its = [...story.value.circles, ...story.value.more].find((c) => c.items.includes(item));
  root.value?.scrollIntoView({ block: 'start', behavior: glide() });
  if (!its) return;
  if (story.value.more.includes(its)) all.value = true;
  picked.value = its.id;
  // The button that was pressed stands below, out of sight.
  await nextTick();
  side.value
    ?.querySelector<HTMLElement>('[data-testid="attack-back"]')
    ?.focus({ preventScroll: true });
}
/** A marker over the chart: with Pro the page goes to that moment, else to its circle. */
function toMoment(id: string) {
  const m = story.value.moments.find((x) => x.id === id);
  if (!m) return;
  if (scrub.value) head.value = Date.parse(m.at);
  const its = circleOfMoment(story.value, m);
  if (its) void pick(its.id);
}
defineExpose({ show });

// ---- a step that was copied ----

/** The step somebody just copied; the page asks more often until the agent has seen it. */
const waiting = ref<{ id: string; since: number } | null>(null);
const WAIT_MS = 10_000;
const GIVE_UP_MS = 10 * 60_000;
const said = ref('');
const poll = usePolling(async () => {
  if (waiting.value && Date.now() - waiting.value.since > GIVE_UP_MS) poll.stop();
  else await props.refresh();
}, WAIT_MS);
onBeforeUnmount(() => poll.stop());
function wait(id: string) {
  waiting.value = { id, since: Date.now() };
  poll.start();
}
watch(story, (now) => {
  const id = waiting.value?.id;
  const its = now.steps.find((x) => x.id === id);
  if (!id || (its && !its.done)) return;
  if (its) said.value = props.s.page('attack.status', { step: props.s.say(its.title) });
  waiting.value = null;
  poll.stop();
});
const mark = (x: StoryStep, done: boolean) => emit('mark', x.id, done);

// ---- its CPU ----

const { cpu, load } = useAttackCpu();
const node = computed(() => busyNode(items.value, story.value.nodes));
watch(
  [() => props.answer, node],
  () => void load(props.cluster.id, props.answer.side, node.value, span.value),
  { immediate: true },
);
</script>

<template>
  <section
    ref="root"
    class="scroll-mt-4 overflow-hidden rounded-[28px] bg-page-panel shadow-page-panel"
    :aria-label="s.say(story.title)"
    :data-state="shown.state"
    data-testid="security-attack"
  >
    <div
      class="flex flex-wrap items-center gap-x-6 gap-y-3.5 px-8 pt-7 pb-4.5 max-md:gap-x-4 max-md:px-4.5 max-md:pt-5.5"
    >
      <span
        :class="['beat size-4 flex-none rounded-full', DOT[mood]]"
        :data-motion="mood === 'bad' ? motion : 'off'"
        :data-mood="mood"
        data-testid="attack-dot"
        aria-hidden="true"
      />
      <div class="min-w-0 flex-[1_1_300px]">
        <h2
          class="text-[34px] leading-[1.12] font-[750] tracking-[-0.035em] text-balance [overflow-wrap:anywhere] max-md:text-[27px]"
          data-testid="attack-title"
        >
          {{ title }}
        </h2>
        <p
          class="mt-1 min-h-[26px] text-[17px] leading-normal [overflow-wrap:anywhere] text-page-muted tabular-nums"
          data-testid="attack-line"
        >
          <template v-if="head !== null">{{ clock(head) }}</template>
          <template v-else>{{ [lasted, s.say(story.text)].filter(Boolean).join(' ') }}</template>
        </p>
        <template v-if="head === null">
          <p
            v-if="story.silent"
            class="mt-0.5 text-[15px] leading-normal [overflow-wrap:anywhere] text-page-amber-text"
            data-testid="attack-silent"
          >
            {{ s.say(story.silent) }}
          </p>
          <p
            v-if="story.way"
            class="mt-0.5 text-[15px] leading-normal [overflow-wrap:anywhere] text-page-muted"
            data-testid="attack-way"
          >
            {{ s.say(story.way) }}
          </p>
        </template>
      </div>
      <component
        :is="replay"
        v-if="replay"
        v-model:head="head"
        :window="span"
        :moments="times"
        :motion="motion"
      />
      <button
        v-else-if="known && !pro"
        ref="offer"
        type="button"
        class="flex min-h-12 items-center gap-2.5 rounded-full bg-page-pill px-5.5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
        :aria-expanded="offering ? 'true' : 'false'"
        data-testid="attack-replay-offer"
        @click="offering = !offering"
      >
        <Play class="size-4 fill-current" aria-hidden="true" />{{ $t('security.attack.replay') }}
        <span
          class="rounded-[6px] border border-page-green/50 px-2 py-0.5 text-13 leading-tight font-bold text-page-green-text"
          >{{ $t('nav.pro') }}</span
        >
      </button>
    </div>
    <AttackOffer v-if="offering && known && !pro" :side="answer.side" @close="later" />

    <div
      ref="mid"
      :class="[
        'flex items-stretch gap-5 px-5 pb-2 max-md:px-2.5',
        beside ? 'flex-nowrap' : 'flex-wrap',
      ]"
    >
      <aside
        ref="side"
        :class="[
          'box-border min-w-0 scroll-mt-4 rounded-[20px] bg-page-raised p-5.5 text-page-text max-md:p-4.5',
          beside ? 'order-2 min-h-[560px] flex-[0_0_clamp(320px,31%,350px)]' : 'flex-[1_1_100%]',
        ]"
        :aria-label="$t('security.attack.side')"
        data-testid="attack-side"
      >
        <AttackFacts
          v-if="circle"
          :circle="circle"
          :story="shown"
          :items="items"
          :ctx="ctx"
          :s="s"
          @back="pick(null)"
          @step="openAt"
        />
        <AttackSteps
          v-show="!circle"
          ref="steps"
          v-model:open="openStep"
          :steps="story.steps"
          :done="story.done"
          :s="s"
          :now="second"
          :name="cluster.name"
          :can="can"
          :busy="busy"
          :waiting="waiting"
          @wait="wait"
          @mark="mark"
          @mine="emit('mine', $event)"
          @ours="emit('ours')"
        />
        <span class="sr-only" role="status">{{ said }}</span>
      </aside>
      <div
        :class="['flex min-w-0 flex-col', beside ? 'order-1 flex-[1_1_540px]' : 'flex-[1_1_100%]']"
      >
        <AttackGraph
          :story="story"
          :shown="shown"
          :s="s"
          :picked="picked"
          :motion="motion"
          :tall="tall"
          @pick="pick"
        />
        <template v-if="story.more.length">
          <button
            type="button"
            class="mt-1 inline-flex min-h-11 items-center self-start rounded-full px-4 text-[15px] font-semibold text-page-body hover:text-page-text hover:underline focus-visible:outline-3 focus-visible:-outline-offset-2 focus-visible:outline-page-text"
            :aria-expanded="all ? 'true' : 'false'"
            data-testid="attack-more"
            @click="all = !all"
          >
            {{
              all
                ? $t('security.attack.less')
                : $t('security.attack.more', { n: story.more.length }, story.more.length)
            }}
          </button>
          <div v-if="all" class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
            <AttackRow
              v-for="c in story.more"
              :key="c.id"
              :circle="c"
              :s="s"
              :picked="picked === c.id"
              here
              :tied="false"
              :motion="motion"
              @click="pick(picked === c.id ? null : c.id)"
            />
          </div>
        </template>
        <p
          v-if="around"
          class="px-3 py-1.5 text-14 leading-normal [overflow-wrap:anywhere] text-page-muted"
          data-testid="attack-around"
        >
          {{ $t('security.attack.around', { names: around }) }}
        </p>
      </div>
    </div>

    <AttackTime
      :story="story"
      :items="items"
      :s="s"
      :window="span"
      :node="cpu?.node ?? null"
      :points="cpu?.points ?? null"
      :step="cpu?.step ?? 60"
      :head="head"
      :drags="!!scrub && head === null"
      @pick="toMoment"
    >
      <component :is="scrub" v-if="scrub" v-model:head="head" :window="span" />
    </AttackTime>
  </section>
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
</style>
