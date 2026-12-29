<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useCopy } from '@/composables/useCopy';
import type { CardSize } from '@/composables/useCardSize';
import { shortened } from '@/lib/securityReach';
import { answersOf, type AnswerHow, type Row, type Speaker } from '@/lib/security';
import type { SceneDetail, SideStep } from '@/lib/securityScenes';
import SecurityFix from '../SecurityFix.vue';
import WholeWords from '../WholeWords.vue';

// The side box, shared by every scene (SPEC §4.20, ADR-360): what the pressed door, login, hour or
// container is, its facts, and the one thing to do about it at the bottom. It is as high as the
// scene beside it, and on a phone as high as what is in it. "How to close it" shows the command;
// after Copy it waits for the agent, because a door is only closed when WatchLog saw it closed.
const props = defineProps<{
  detail: SceneDetail;
  s: Speaker;
  /** Whether this person may answer. */
  can: boolean;
  /** An answer is on its way. */
  busy: boolean;
  /** The lights stand still because somebody paused them. */
  paused: boolean;
  /** Reduced motion: there is nothing to pause. */
  still: boolean;
  size: CardSize;
}>();
const emit = defineEmits<{
  answer: [findings: Row['findings'], how: AnswerHow];
  jump: [];
  pause: [];
  no: [];
  undo: [];
  show: [item: string];
}>();

/** The commands are shown on a second press. */
const how = ref(false);
/** A command was copied: the agent has to see it now. */
const waiting = ref(false);
/** The agents look once a minute: after this long it wasn't run, or didn't help. */
const PATIENCE_MS = 5 * 60_000;
let patience: ReturnType<typeof setTimeout> | undefined;
watch(waiting, (on) => {
  clearTimeout(patience);
  if (on) patience = setTimeout(() => (waiting.value = false), PATIENCE_MS);
});
onBeforeUnmount(() => clearTimeout(patience));
watch(
  () => `${props.detail.id} ${props.detail.row?.code ?? ''}`,
  () => (how.value = waiting.value = false),
);

const row = computed(() => props.detail.row ?? null);
const groups = computed(() => row.value?.fixes ?? []);
const steps = computed<SideStep[]>(
  () => props.detail.steps ?? groups.value.flatMap((g) => g.steps as SideStep[]),
);
/** Whether the commands stand there now: at once, or after a press. */
const shows = computed(() => !!props.detail.steps?.length || (how.value && !!steps.value.length));
/** One command is copied by the large button, with what else is to know around it; several have a
 * button each. */
const single = computed(() => {
  const its = steps.value.filter((x) => x.cmd);
  return its.length === 1 && groups.value.length < 2 ? its[0]! : null;
});
const around = computed(() => {
  const i = single.value ? steps.value.indexOf(single.value) : -1;
  return { before: steps.value.slice(0, Math.max(0, i)), after: steps.value.slice(i + 1) };
});
const answers = computed(() => (props.can && row.value ? answersOf(row.value.findings) : null));
/** "Yes, it's ours" is the first thing it asks. */
const asks = computed(
  () => !!answers.value && (props.detail.question || row.value?.level === 'odd'),
);

const { state, copy } = useCopy();
async function take() {
  await copy(single.value!.cmd!);
  if (state.value === 'copied' && !props.detail.steps) waiting.value = true;
}
const copyLabel = computed(() =>
  state.value === 'copied'
    ? 'security.fix.copied'
    : state.value === 'failed'
      ? 'security.fix.failed'
      : 'security.scene.side.copy',
);

type Act = 'show' | 'jump' | 'ours' | 'how' | 'copy' | 'waiting' | 'no' | 'pause' | 'undo' | 'back';
const main = computed<Act | null>(() => {
  const d = props.detail;
  if (d.attack) return 'show';
  if (d.jump) return 'jump';
  if (shows.value) return waiting.value ? 'waiting' : single.value ? 'copy' : null;
  if (asks.value) return 'ours';
  return d.ask && steps.value.length ? 'how' : null;
});
const second = computed<Act | null>(() => {
  const d = props.detail;
  if (d.pause) return props.still ? null : 'pause';
  if (d.undo) return 'undo';
  if (shows.value) return waiting.value ? null : 'back';
  if (!asks.value) return null;
  return d.question ? 'no' : steps.value.length ? 'how' : null;
});
function act(what: Act | null) {
  if (what === 'show') emit('show', props.detail.attack!);
  else if (what === 'jump') emit('jump');
  else if (what === 'ours') emit('answer', row.value!.findings, 'ours');
  else if (what === 'how') how.value = true;
  else if (what === 'copy') void take();
  else if (what === 'no') emit('no');
  else if (what === 'pause') emit('pause');
  else if (what === 'undo') emit('undo');
  else if (what === 'back') how.value = waiting.value = false;
}
const WORD: Record<Exclude<Act, 'show' | 'jump' | 'how' | 'ours' | 'copy'>, string> = {
  waiting: 'security.scene.side.wait',
  no: 'security.scene.logins.notUs',
  pause: 'security.visitors.pause',
  undo: 'security.scene.logins.undo',
  back: 'security.scene.side.back',
};
const TEST: Partial<Record<Act, string>> = {
  ours: 'scene-ours',
  how: 'scene-how',
  copy: 'security-copy',
  waiting: 'scene-waiting',
  no: 'scene-no',
  back: 'scene-back',
  pause: 'scene-pause',
  undo: 'scene-undo',
  jump: 'scene-jump',
  show: 'security-show',
};
/** A very long name is cut in its middle; the whole one is shown on hover. */
const HEAD = 17;
const ROW = 34;
/** Up to `ROW` letters a name may take two lines; a longer one is cut so that it takes one. */
const room = (label: string) => Math.max(8, 23 - label.length);
const cut = (text: string, most: number, to = most) =>
  text.replace(/\S+/g, (word) => (word.length > most ? shortened(word, to) : word));
const whole = (text: string, most: number) => (cut(text, most) === text ? undefined : text);
/** A word that fills the box by itself, such as a machine's full name, may break anywhere. */
const LONG = /\S{16}/;
/** Beside "Back": something may have to stay like this. */
const other = computed(() =>
  shows.value && !waiting.value && !props.detail.steps && !asks.value ? answers.value : null,
);
</script>

<template>
  <aside class="side" :data-size="size" data-testid="scene-side">
    <div aria-live="polite" class="said">
      <span v-if="detail.good" aria-hidden="true" class="tick">
        <svg viewBox="0 0 24 24" width="25" height="25"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      </span>
      <h2 class="head" :title="whole(detail.head, HEAD)" data-testid="scene-side-head">
        <WholeWords :text="cut(detail.head, HEAD)" :most="HEAD" />
      </h2>
      <p class="say">{{ detail.say }}</p>
      <template v-if="!shows">
        <span v-if="detail.over" class="lead">{{ detail.over }}</span>
        <div
          v-for="(r, i) in detail.rows"
          :key="i"
          :class="['row', { long: LONG.test(r.x) }]"
          data-testid="scene-side-row"
        >
          <span :class="['k', { whole: r.k.length < 13 }]">{{ r.k }}</span>
          <b class="x" :title="whole(r.x, ROW)"
            ><WholeWords :text="cut(r.x, ROW, room(r.k))" :most="room(r.k)"
          /></b>
        </div>
      </template>
    </div>

    <div v-if="shows" class="drop" data-testid="scene-steps">
      <template v-if="single">
        <p v-for="(x, i) in around.before" :key="i" class="why">{{ s.say(x.text) }}</p>
        <p v-if="!detail.steps" class="why">{{ s.say(single.text) }}</p>
        <span v-if="single.where" class="where">{{ s.say(single.where) }}</span>
        <code class="cmd" data-testid="security-command"
          ><WholeWords :text="single.cmd!" :most="24"
        /></code>
        <p v-for="(x, i) in around.after" :key="i" class="why after">{{ s.say(x.text) }}</p>
      </template>
      <template v-else>
        <section v-for="(g, i) in groups" :key="i" class="group">
          <h3 v-if="groups.length > 1" class="place">{{ s.say(g.place) }}</h3>
          <ol class="steps">
            <SecurityFix
              v-for="(step, n) in g.steps"
              :key="n"
              :step="step"
              :s="s"
              small
              @copied="waiting = true"
            />
          </ol>
        </section>
      </template>
    </div>

    <div v-if="main || second" class="acts">
      <button
        v-if="main"
        type="button"
        class="main"
        :data-waiting="main === 'waiting' || undefined"
        :aria-disabled="main === 'waiting' || undefined"
        :disabled="busy && main === 'ours'"
        :data-testid="TEST[main]"
        @click="act(main)"
      >
        <span v-if="main === 'waiting'" aria-hidden="true" class="spin" />
        <span aria-live="polite">{{
          main === 'jump'
            ? detail.jump
            : main === 'show'
              ? (detail.jump ?? $t('security.attack.show'))
              : main === 'how'
                ? detail.ask
                : main === 'ours'
                  ? $t('security.answers.ours', row!.findings.length)
                  : main === 'copy'
                    ? $t(copyLabel)
                    : $t(WORD[main as keyof typeof WORD])
        }}</span>
      </button>
      <div v-if="second || other" class="seconds">
        <button
          v-if="second"
          type="button"
          class="second"
          :disabled="busy && (second === 'no' || second === 'undo')"
          :data-testid="TEST[second]"
          @click="act(second)"
        >
          {{
            second === 'pause' && paused
              ? $t('security.visitors.play')
              : second === 'how'
                ? detail.ask
                : $t(WORD[second as keyof typeof WORD])
          }}
        </button>
        <template v-if="other">
          <button
            type="button"
            class="second"
            :disabled="busy"
            data-testid="security-ours"
            @click="emit('answer', row!.findings, 'ours')"
          >
            {{
              detail.shared
                ? $t('security.scene.side.purposeAll', { n: detail.shared })
                : $t(`security.answers.${other.kind}`, row!.findings.length)
            }}
          </button>
          <button
            v-if="other.done && !detail.shared"
            type="button"
            class="second"
            :disabled="busy"
            data-testid="security-done"
            @click="emit('answer', row!.findings, 'done')"
          >
            {{ $t('security.answers.done') }}
          </button>
        </template>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.side {
  display: flex;
  flex: 1 1 320px;
  flex-direction: column;
  box-sizing: border-box;
  max-width: 100%;
  min-height: 430px;
  padding: 24px;
  border-radius: 20px;
  background: var(--page-raised);
  color: var(--page-text);
}
.side[data-size='middle'] {
  flex: 0 0 270px;
  min-height: 400px;
  padding: 20px;
}
.side[data-size='narrow'] {
  flex: 1 1 100%;
  min-height: 0;
  padding: 20px;
}
.said {
  display: flex;
  flex-direction: column;
}
.tick {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-bottom: 14px;
  border-radius: 50%;
  background: var(--sec-green-node);
  color: var(--page-green-text);
  animation: enter 0.25s ease-out;
}
.tick svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.head {
  font-size: 23px;
  line-height: 1.2;
  font-weight: 720;
  letter-spacing: -0.025em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.whole {
  white-space: nowrap;
}
.say {
  margin: 8px 0 16px;
  font-size: 16px;
  line-height: 1.5;
  color: var(--page-body);
  text-wrap: pretty;
  overflow-wrap: anywhere;
}
.lead {
  padding-bottom: 8px;
  font-size: 14px;
  line-height: 1.5;
  font-weight: 600;
  color: var(--page-muted);
}
.row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 11px 0;
  border-top: 1px solid var(--page-hairline);
  font-size: 15px;
  line-height: 1.5;
}
.k {
  flex: 0 1 auto;
  min-width: min-content;
  color: var(--page-muted);
}
.x {
  flex: 0 1 auto;
  font-weight: 620;
  text-align: right;
  overflow-wrap: break-word;
}
.long .k {
  flex: none;
}
.long .x {
  min-width: 0;
  overflow-wrap: anywhere;
}
.drop {
  animation: enter 0.25s ease-out;
}
.why {
  margin-bottom: 4px;
  font-size: 15px;
  line-height: 1.5;
  color: var(--page-body);
  overflow-wrap: anywhere;
}
.after {
  margin: 12px 0 0;
}
.where {
  display: block;
  margin: 12px 0 6px;
  font-size: 13px;
  line-height: 1.5;
  font-weight: 600;
  color: var(--page-muted);
}
.cmd {
  display: block;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--sec-code);
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.55;
  font-weight: 500;
  color: var(--page-text);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.group + .group {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--page-hairline);
}
.place {
  margin-bottom: 6px;
  font-size: 15px;
  line-height: 1.5;
  font-weight: 650;
  overflow-wrap: anywhere;
}
.steps {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.acts {
  margin-top: auto;
  padding-top: 18px;
}
.main {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-height: 50px;
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--page-cta);
  font-size: 16px;
  font-weight: 650;
  color: var(--page-on-cta);
}
.main:hover:not([data-waiting]) {
  opacity: 0.9;
}
.main[data-waiting] {
  background: var(--page-pill);
  color: var(--page-text);
  cursor: default;
}
.seconds {
  display: flex;
  flex-wrap: wrap;
  margin-top: 6px;
}
.second {
  flex: 1 1 auto;
  min-height: 48px;
  padding: 1px 6px;
  border-radius: 99px;
  font-size: 15px;
  font-weight: 600;
  color: var(--page-body);
}
.second:hover {
  color: var(--page-text);
}
button:disabled {
  opacity: 0.6;
}
button:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.spin {
  box-sizing: border-box;
  flex: none;
  width: 16px;
  height: 16px;
  border: 2.5px solid var(--page-text);
  border-right-color: transparent;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drop,
  .tick,
  .spin {
    animation: none;
  }
}
</style>
