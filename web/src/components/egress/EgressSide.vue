<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CardSize } from '@/composables/useCardSize';
import { useCopy } from '@/composables/useCopy';
import type { Act, Button, Panel } from '@/lib/egressMap';

// The box beside the Egress map (ADR-367): the first question, what is pressed, or that all is
// known. What it says comes from lib/egressMap; the page does what its buttons mean. Only Owners
// and Admins answer: others read the question and who can.
const props = defineProps<{
  panel: Panel;
  /** A place's days as heights in %, the oldest first; null while they load, empty for none. */
  bars: number[] | null;
  can: boolean;
  busy: boolean;
  size: CardSize;
}>();
const emit = defineEmits<{ act: [act: Act]; close: [] }>();

/** What only an Owner or Admin may press. */
const ANSWERS = new Set<Act>(['yes', 'no', 'shut', 'undo']);
const shown = computed<Button[]>(() =>
  props.panel.acts.filter((a) => props.can || !ANSWERS.has(a.act)),
);
const asksOthers = computed(
  () => !props.can && props.panel.acts.some((a) => a.act === 'yes' || a.act === 'shut'),
);

const copied = ref(-1);
const { state, copy } = useCopy();
async function take(i: number, cmd: string) {
  copied.value = i;
  await copy(cmd);
}
const copyWord = (i: number) =>
  copied.value !== i || state.value === 'idle'
    ? 'egress.map.act.copy'
    : state.value === 'copied'
      ? 'egress.map.act.copied'
      : 'egress.map.act.copyFailed';

const root = ref<HTMLElement | null>(null);
defineExpose({ root });
</script>

<template>
  <aside
    ref="root"
    class="side"
    tabindex="-1"
    aria-live="polite"
    :data-size="size"
    data-testid="egress-side"
  >
    <div :key="panel.id" class="in">
      <div class="kick">
        <span :class="panel.tone" data-testid="egress-kick">{{ panel.kick }}</span>
        <button
          v-if="panel.close"
          type="button"
          class="close"
          :aria-label="$t('egress.map.act.close')"
          data-testid="egress-close"
          @click="emit('close')"
        >
          <svg class="ic" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <h3 class="head" data-testid="egress-side-head">{{ panel.head }}</h3>
      <p class="say" data-testid="egress-say">{{ panel.text }}</p>
      <div
        v-if="panel.days && (!bars || bars.length > 1)"
        :class="['days', { wait: !bars }]"
        data-testid="egress-days"
      >
        <div class="bars" aria-hidden="true">
          <i v-for="(h, i) in bars ?? []" :key="i" :style="{ height: `${h}%` }" />
        </div>
        <div class="span">
          <span>{{ $t('egress.map.days.from', { n: bars?.length ?? 14 }) }}</span>
          <span>{{ $t('egress.map.days.to') }}</span>
        </div>
      </div>
      <dl class="facts">
        <div v-for="(f, i) in panel.facts" :key="i" class="fact" data-testid="egress-fact">
          <dt>{{ f.k }}</dt>
          <dd>{{ f.v }}</dd>
        </div>
      </dl>
      <ol v-if="panel.steps.length" class="steps" data-testid="egress-steps">
        <li v-for="(x, i) in panel.steps" :key="i">
          <span class="n" aria-hidden="true">{{ i + 1 }}</span>
          <div class="step">
            <b>{{ x.text }}</b>
            <div v-if="x.cmd" class="cmd">
              <code data-testid="egress-command">{{ x.cmd }}</code>
              <button
                type="button"
                class="copy"
                data-testid="egress-copy"
                :data-state="copied === i ? state : 'idle'"
                @click="take(i, x.cmd)"
              >
                <span class="sr-only">{{ $t(copyWord(i)) }}</span>
                <svg class="ic" aria-hidden="true" viewBox="0 0 24 24" width="15" height="15">
                  <path
                    :d="
                      copied === i && state === 'copied'
                        ? 'M5 12.5l4.5 4.5L19 7.5'
                        : 'M9 9h11v11H9zM5 15H4V4h11v1'
                    "
                  />
                </svg>
              </button>
            </div>
          </div>
        </li>
      </ol>
      <div class="acts">
        <button
          v-for="a in shown"
          :key="a.act"
          type="button"
          :class="['pill', { main: a.main }]"
          :disabled="busy && ANSWERS.has(a.act) && a.act !== 'no'"
          :data-testid="`egress-${a.act}`"
          @click="emit('act', a.act)"
        >
          {{ a.name }}
        </button>
        <p v-if="asksOthers" class="who" data-testid="egress-viewer">
          {{ $t('egress.map.ask.viewer') }}
        </p>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.side {
  display: flex;
  flex: 0 0 288px;
  flex-direction: column;
  box-sizing: border-box;
  min-height: 440px;
  padding: 22px;
  border-radius: 22px;
  background: var(--page-raised);
  outline: none;
  scroll-margin: 12px;
}
.in {
  display: flex;
  flex: 1;
  flex-direction: column;
  animation: in 0.28s ease-out;
}
@keyframes in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.kick {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 30px;
  font-size: 14px;
  font-weight: 650;
}
.muted {
  color: var(--page-muted);
}
.amber {
  color: var(--page-amber-text);
}
.green {
  color: var(--page-green-text);
}
.red {
  color: var(--page-red-text);
}
.close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin: -7px -12px -7px 0;
  border-radius: 12px;
  color: var(--page-muted);
}
.close:hover {
  color: var(--page-text);
}
.ic {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.head {
  margin-top: 6px;
  font-size: 22px;
  line-height: 1.22;
  font-weight: 720;
  letter-spacing: -0.02em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.say {
  margin-top: 10px;
  font-size: 15px;
  color: var(--page-body);
  overflow-wrap: anywhere;
}
.days {
  margin-top: 16px;
}
.wait {
  visibility: hidden;
}
.bars {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 54px;
}
.bars i {
  flex: 1;
  min-height: 3px;
  border-radius: 3px;
  background: var(--page-green);
}
.span {
  display: flex;
  justify-content: space-between;
  margin-top: 5px;
  font-size: 12px;
  color: var(--page-muted);
}
.facts {
  margin-top: 14px;
}
.fact {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  padding: 9px 0;
  border-top: 1px solid var(--page-hairline);
}
.fact dt {
  flex: 0 0 auto;
  max-width: 62%;
  color: var(--page-muted);
  overflow-wrap: anywhere;
}
.fact dd {
  font-weight: 600;
  text-align: right;
  overflow-wrap: anywhere;
}
.steps li {
  display: flex;
  gap: 11px;
  margin-top: 14px;
}
.n {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--page-pill);
  font-size: 13px;
  font-weight: 700;
}
.step {
  min-width: 0;
}
.step b {
  font-weight: 620;
}
.cmd {
  position: relative;
}
.cmd code {
  display: block;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--sec-code);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.5;
  font-weight: 500;
  overflow-wrap: anywhere;
}
/* Copy comes with the mouse or the keyboard; a finger has it all the time. */
.copy {
  position: absolute;
  top: 2px;
  right: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--sec-code);
  color: var(--page-muted);
  opacity: 0;
}
.copy:hover {
  color: var(--page-text);
}
.copy[data-state='copied'] {
  color: var(--page-green-text);
}
.cmd:hover .copy,
.copy:focus-visible,
.copy[data-state='copied'],
.copy[data-state='failed'] {
  opacity: 1;
}
@media (hover: none) {
  .cmd code {
    padding-right: 46px;
  }
  .copy {
    width: 44px;
    height: 44px;
    opacity: 1;
  }
}
.acts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: auto;
  padding-top: 20px;
}
.pill {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 0 20px;
  border-radius: 999px;
  font-size: 15px;
  font-weight: 650;
  color: var(--page-body);
  overflow-wrap: anywhere;
}
.pill:hover {
  color: var(--page-text);
}
.pill.main {
  background: var(--page-cta);
  color: var(--page-on-cta);
}
.pill.main:hover {
  opacity: 0.9;
}
.pill:disabled {
  opacity: 0.6;
}
.who {
  color: var(--page-muted);
}
button:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.side[data-size='narrow'] {
  order: -1;
  flex: 1 1 auto;
  min-height: 0;
}
.side[data-size='middle'] {
  flex-basis: 264px;
  padding: 18px;
}
@media (prefers-reduced-motion: reduce) {
  .in {
    animation: none;
  }
}
</style>
