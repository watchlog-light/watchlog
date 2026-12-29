<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { StoryStep } from '@watchlog/security-words';
import { Check, LoaderCircle } from '@lucide/vue';
import { computed, nextTick, ref, watch } from 'vue';
import { useCopy } from '@/composables/useCopy';
import { momentWords, type Speaker } from '@/lib/security';

// "Stop them" (ADR-357): what ends the attack, one step open at a time. A command is copied and
// run by a person; the tick comes from what the agent sees after it, never from the button. After
// five minutes without one the step says so, and an Owner or Admin can say they did it another
// way. What still runs isn't done because somebody says so (`mark`).
const props = defineProps<{
  steps: StoryStep[];
  done: number;
  s: Speaker;
  now: number;
  /** The cluster's or fleet's name: whom to wait for where a step has no server of its own. */
  name: string;
  can: boolean;
  busy: boolean;
  /** The step that is waited for, and since when. */
  waiting: { id: string; since: number } | null;
}>();
const emit = defineEmits<{
  wait: [id: string];
  mark: [step: StoryStep, done: boolean];
  /** What this step is about is ours. */
  mine: [step: StoryStep];
  ours: [];
}>();
/** The step that is open; the page opens one too, from a circle. */
const open = defineModel<string | null>('open', { default: null });
/** So long the agent and the worker may take after a command: longer means it didn't work. */
const LATE_MS = 5 * 60_000;

const { state: copied, copy } = useCopy();
const list = ref<HTMLElement | null>(null);
const next = computed(() => props.steps.find((x) => !x.done) ?? null);
// The first that isn't done is open. Once the open one is ticked, or is no step any more, it is
// the next one's turn; a step that was done before can be opened and read.
watch(
  () => {
    const its = props.steps.find((x) => x.id === open.value);
    return { id: open.value, over: !!its?.done, lost: open.value !== null && !its };
  },
  (is, was) => {
    const first = !was && is.id === null;
    if (first || is.lost || (was?.id === is.id && is.over && !was.over))
      open.value = next.value?.id ?? null;
  },
  { immediate: true },
);
const toggle = (x: StoryStep) => (open.value = open.value === x.id ? null : x.id);

const waits = (x: StoryStep) => props.waiting?.id === x.id;
const late = (x: StoryStep) => waits(x) && x.sees && props.now - props.waiting!.since >= LATE_MS;
async function run(x: StoryStep) {
  await copy(x.cmd!);
  if (copied.value === 'copied') emit('wait', x.id);
}
/** The button of a step nobody but a person can tick. */
const label = (x: StoryStep) =>
  x.id.startsWith('move ')
    ? 'moved'
    : x.id.startsWith('replace ')
      ? 'replaced'
      : /^secrets? /.test(x.id)
        ? 'changed'
        : 'did';

const headOf = (id: string | null) =>
  [...(list.value?.querySelectorAll<HTMLElement>('[data-step]') ?? [])]
    .find((el) => el.dataset.step === id)
    ?.querySelector<HTMLElement>('button');
/** Opens a step and brings it into view, for the button beside a circle. */
async function show(id: string) {
  open.value = id;
  await nextTick();
  headOf(id)?.focus();
}
defineExpose({ show });

/** The step whose answer was given: its button goes with the answer, and the focus to its name. */
const said = ref<string | null>(null);
function say(x: StoryStep, what: () => void) {
  said.value = x.id;
  what();
}
watch(
  () => props.busy,
  async (busy) => {
    if (busy || said.value === null) return;
    const id = said.value;
    said.value = null;
    await nextTick();
    const at = document.activeElement;
    if (at && at !== document.body) return;
    (headOf(id) ?? headOf(open.value))?.focus({ preventScroll: true });
  },
);

const PILL =
  'flex min-h-11.5 w-full items-center justify-center gap-2.5 rounded-full px-5 text-[15px] font-[650] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-60';
</script>

<template>
  <div data-testid="attack-steps">
    <div class="flex items-baseline justify-between gap-3">
      <h3 class="text-[21px] leading-tight font-[720] tracking-[-0.025em] text-page-text">
        {{ $t('security.attack.steps.title') }}
      </h3>
      <span class="flex-none text-14 text-page-muted tabular-nums" data-testid="attack-done">{{
        $t('security.attack.steps.done', { done, n: steps.length })
      }}</span>
    </div>
    <div class="mt-3 mb-2 h-1.5 overflow-hidden rounded-full bg-page-hairline" aria-hidden="true">
      <div
        class="h-full rounded-full bg-page-green transition-[width] duration-500 motion-reduce:transition-none"
        :style="{ width: `${(done / Math.max(1, steps.length)) * 100}%` }"
      />
    </div>
    <ol ref="list">
      <li
        v-for="(x, i) in steps"
        :key="x.id"
        class="border-t border-page-hairline first:border-t-0"
        :data-step="x.id"
        :data-done="x.done ? 'true' : 'false'"
        data-testid="attack-step"
      >
        <button
          type="button"
          :class="[
            'flex min-h-[50px] w-full items-center gap-3 rounded-[10px] py-1.5 text-left text-16 leading-snug font-[640] focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-page-text',
            x.done ? 'text-page-green-text' : 'text-page-text',
          ]"
          :aria-expanded="open === x.id ? 'true' : 'false'"
          @click="toggle(x)"
        >
          <span
            :class="[
              'flex size-7 flex-none items-center justify-center rounded-full text-14 font-bold tabular-nums',
              x.done
                ? 'bg-sec-green-node text-page-green-text'
                : open === x.id
                  ? 'bg-sec-red-solid text-sec-on-red'
                  : 'bg-sec-code text-page-text',
            ]"
          >
            <Check v-if="x.done" class="size-4" :stroke-width="2.6" aria-hidden="true" />
            <template v-else>{{ i + 1 }}</template>
            <span v-if="x.done" class="sr-only">{{ $t('security.attack.steps.ticked') }}</span>
          </span>
          <span class="min-w-0 [overflow-wrap:anywhere]">{{ s.say(x.title) }}</span>
        </button>
        <div v-if="open === x.id" class="drop pb-4 pl-10" data-testid="attack-step-open">
          <p
            v-if="x.done && x.at"
            class="text-[15px] leading-normal text-page-green-text"
            data-testid="attack-step-how"
          >
            {{ $t(`security.attack.steps.${x.how}`, { time: momentWords(x.at, now) }) }}
          </p>
          <p class="text-[15px] leading-normal [overflow-wrap:anywhere] text-page-muted">
            {{ s.line(x.text) }}
          </p>
          <template v-if="x.cmd && !x.done">
            <span v-if="x.where" class="mt-3 mb-1.5 block text-13 font-semibold text-page-muted">{{
              s.say(x.where)
            }}</span>
            <code
              class="block rounded-[12px] bg-sec-code px-3.5 py-3 font-mono text-14 leading-normal font-medium [overflow-wrap:anywhere] whitespace-pre-wrap text-page-text"
              data-testid="attack-command"
              >{{ x.cmd }}</code
            >
          </template>

          <template v-if="!x.done">
            <template v-if="x.cmd">
              <p
                v-if="late(x)"
                class="mt-3 rounded-[12px] bg-sec-amber-node px-3.5 py-3 text-[15px] leading-normal text-page-body"
                role="status"
                data-testid="attack-late"
              >
                <b class="font-[650] text-page-text">{{ $t('security.attack.steps.late') }}</b>
                {{ $t('security.attack.steps.lateWhy') }}
              </p>
              <div
                v-else-if="waits(x) && x.sees"
                :class="[PILL, 'mt-2.5 bg-sec-code text-page-text']"
                role="status"
                data-testid="attack-waiting"
              >
                <LoaderCircle
                  class="size-4.5 flex-none animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span class="min-w-0 truncate">{{
                  $t('security.attack.steps.waiting', { name: x.node || name })
                }}</span>
              </div>
              <button
                type="button"
                :class="[
                  PILL,
                  'mt-2.5',
                  waits(x)
                    ? 'min-h-11! bg-transparent text-page-body hover:text-page-text'
                    : 'bg-page-cta text-page-on-cta hover:opacity-90',
                ]"
                data-testid="attack-copy"
                @click="run(x)"
              >
                <span aria-live="polite">{{
                  $t(
                    copied === 'failed'
                      ? 'security.fix.failed'
                      : waits(x)
                        ? 'security.attack.steps.again'
                        : 'security.attack.steps.copy',
                  )
                }}</span>
              </button>
            </template>
            <!-- Said by a person: where nothing can see it, or after a while without a tick. -->
            <template v-if="!x.cmd || !x.sees || late(x)">
              <button
                v-if="can && x.mark"
                type="button"
                :class="[
                  PILL,
                  'mt-2.5',
                  x.cmd
                    ? 'bg-page-pill text-page-text hover:bg-page-secondary-hover'
                    : 'bg-page-cta text-page-on-cta hover:opacity-90',
                ]"
                :disabled="busy"
                data-testid="attack-mark"
                @click="say(x, () => emit('mark', x, true))"
              >
                {{ $t(`security.attack.steps.${x.sees ? 'other' : label(x)}`) }}
              </button>
              <p
                v-else-if="!can || !x.ours || late(x)"
                class="mt-2.5 text-14 leading-normal text-page-muted"
                data-testid="attack-no-mark"
              >
                {{ $t(`security.attack.steps.${can ? 'still' : 'viewer'}`) }}
              </p>
            </template>
            <!-- What isn't known to be theirs may be yours. -->
            <button
              v-if="can && x.ours"
              type="button"
              :class="[PILL, 'mt-2.5 bg-page-pill text-page-text hover:bg-page-secondary-hover']"
              :disabled="busy"
              data-testid="attack-mine"
              @click="say(x, () => emit('mine', x))"
            >
              {{ $t('security.answers.ours', 1) }}
            </button>
          </template>
          <button
            v-else-if="can && x.how === 'marked'"
            type="button"
            class="mt-1.5 inline-flex min-h-11 items-center text-[15px] font-semibold text-page-body hover:text-page-text hover:underline disabled:opacity-60"
            :disabled="busy"
            data-testid="attack-unmark"
            @click="say(x, () => emit('mark', x, false))"
          >
            {{ $t('security.attack.steps.notYet') }}
          </button>
        </div>
      </li>
    </ol>
    <div
      v-if="can"
      class="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-page-hairline pt-2.5"
    >
      <span class="text-14 text-page-muted">{{ $t('security.attack.steps.ours') }}</span>
      <button
        type="button"
        class="inline-flex min-h-11 items-center rounded-full px-3 text-14 font-semibold text-page-body hover:text-page-text hover:underline focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-page-text disabled:opacity-60"
        :disabled="busy"
        data-testid="attack-ours"
        @click="emit('ours')"
      >
        {{ $t('security.attack.steps.oursDo') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.drop {
  animation: enter 0.25s ease-out;
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drop {
    animation: none;
  }
}
</style>
