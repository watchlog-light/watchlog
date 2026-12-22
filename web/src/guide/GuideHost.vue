<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Causes } from '@watchlog/api-types';
import { ArrowRight, Check, ChevronDown, ChevronUp } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { useNarrow } from '@/composables/useNarrow';
import { panelTitleKey } from '@/lib/causes';
import GuideFrame from './GuideFrame.vue';
import { loadCause, loadScenarios, run, setRun, useGuideWords } from './run';
import { causeBodyKey, causeTryFits, planStep, scenarioOf, type StepNo } from './scenarios';
import { guideInQuery, stepAddress, withoutGuide } from './steps';

// The scenario being followed (ADR-314), beside the app's pages in the demo only: its title, its
// four steps, the current step's words, Back and Next. From 1280 px a panel on the right; below,
// a bottom sheet that can fold to one line. The step's region gets GuideFrame; a step whose page
// has nothing to show says so in one line and offers Next.
useGuideWords();
const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const wide = useNarrow('(min-width: 1280px)');
const reduced = useNarrow('(prefers-reduced-motion: reduce)');

const def = computed(() => (run.value ? scenarioOf(run.value.id) : undefined));
const step = computed<StepNo | null>(() =>
  run.value && run.value.step !== 4 ? run.value.step : null,
);

// The address leads: a shared link or the browser's Back names the scenario and the step.
watch(
  () => route.fullPath,
  async () => {
    const g = guideInQuery(route.query);
    if (!g) return;
    const r = run.value;
    if (r && r.id === g.id) {
      if (r.step !== g.step) setRun({ ...r, step: g.step });
      return;
    }
    const o = await loadScenarios()
      .then((d) => d.scenarios.find((s) => s.id === g.id)?.occurrence ?? null)
      .catch(() => null);
    if (o) setRun({ id: g.id, step: g.step, o });
  },
  { immediate: true },
);

// The alert's answer, as its page shows it: step 2's words and step 3's page come from it.
const answer = ref<Causes | null>(null);
const answerFor = ref<string | null>(null);
watch(
  () => run.value?.o.alertId,
  async (id) => {
    answer.value = null;
    answerFor.value = null;
    if (!id || !run.value) return;
    const a = await loadCause(run.value.o);
    if (run.value?.o.alertId !== id) return;
    answer.value = a;
    answerFor.value = id;
  },
  { immediate: true },
);
const loaded = computed(() => !!run.value && answerFor.value === run.value.o.alertId);

const plan = computed(() =>
  def.value && step.value && run.value
    ? planStep(def.value, step.value, run.value.o, answer.value)
    : null,
);
const address = computed(() => (run.value ? stepAddress(run.value, answer.value) : null));
/** On the step's own page (its path; the page may rewrite its query). */
const onPage = computed(() => !!address.value && router.resolve(address.value).path === route.path);

// --- The region ------------------------------------------------------------------------------
const target = ref<HTMLElement | null>(null);
const finding = ref<'idle' | 'finding' | 'found' | 'missing'>('idle');
const sheetH = ref(0);
let search = 0;
let revealed = '';
/** How long a loaded page may go without the region before the step says there is nothing. */
const SETTLE_MS = 2_000;
/** However long the page keeps loading, the step says so after this. */
const CAP_MS = 30_000;
/** A region that shows up later still gets its frame, until this. */
const LATE_MS = 60_000;
/** The page's own signs that it is still loading (skeletons, pulsing blocks, aria-busy). */
const BUSY = '#main .skeleton, #main .animate-pulse, #main [aria-busy="true"]';

function reveal(el: HTMLElement) {
  const main = document.getElementById('main');
  if (!main) return;
  const m = main.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const room = m.height - sheetH.value;
  // A region below a sticky bar says how much room it needs (scroll-margin-top).
  const margin = Math.max(16, parseFloat(getComputedStyle(el).scrollMarginTop) || 0);
  const top = main.scrollTop + (r.top - m.top) - Math.max(margin, (room - r.height) / 2);
  main.scrollTo?.({ top: Math.max(0, top), behavior: reduced.value ? 'auto' : 'smooth' });
}

async function find() {
  const mine = ++search;
  target.value = null;
  const p = plan.value;
  if (!p || !onPage.value) {
    finding.value = 'idle';
    return;
  }
  // Steps 2 and 3 wait for the answer before saying there is nothing.
  if (step.value !== 1 && !loaded.value) {
    finding.value = 'finding';
    return;
  }
  if (!p.selector) {
    finding.value = 'missing';
    return;
  }
  finding.value = 'finding';
  const started = Date.now();
  let quietSince = 0;
  await nextTick();
  while (mine === search) {
    const el = document.querySelector<HTMLElement>(`#main ${p.selector}`);
    if (el) {
      target.value = el;
      finding.value = 'found';
      const key = `${run.value?.id}:${step.value}:${route.path}`;
      if (revealed !== key) {
        revealed = key;
        reveal(el);
      }
      return;
    }
    const now = Date.now();
    if (document.querySelector(BUSY)) quietSince = 0;
    else if (!quietSince) quietSince = now;
    const settled = quietSince > 0 && now - quietSince >= SETTLE_MS;
    if (finding.value === 'finding' && (settled || now - started >= CAP_MS)) {
      finding.value = 'missing';
    }
    if (now - started >= LATE_MS) return;
    await new Promise((r) => setTimeout(r, finding.value === 'missing' ? 1_000 : 200));
  }
}
watch([() => route.path, () => plan.value?.selector, step, onPage, loaded], () => void find(), {
  immediate: true,
  flush: 'post',
});
onBeforeUnmount(() => {
  search++;
  document.documentElement.classList.remove('guide-sheet');
});

// --- Moving between steps --------------------------------------------------------------------
async function go(n: StepNo | 4) {
  let r = run.value;
  if (!r) return;
  if (n === 3 && !loaded.value) {
    answer.value = await loadCause(r.o);
    answerFor.value = r.o.alertId;
  }
  // The evidence may depend on the alert still firing (a held lock): asked again now.
  if (n === 3) {
    const now = await loadScenarios(Date.now(), true)
      .then((d) => d.scenarios.find((s) => s.id === r!.id)?.occurrence ?? null)
      .catch(() => null);
    if (now && now.alertId === r.o.alertId) r = { ...r, o: now };
    else if (now) r = { ...r, o: { ...r.o, firing: false } };
  }
  const next = { ...r, step: n };
  setRun(next);
  open.value = true;
  await router.push(stepAddress(next, answer.value));
}
const next = () => step.value && void go(step.value === 3 ? 4 : ((step.value + 1) as StepNo));
const back = () => step.value && step.value > 1 && void go((step.value - 1) as StepNo);
function all() {
  setRun(null);
  void router.push({ name: 'scenarios' });
}
function leave() {
  setRun(null);
  void router.replace(withoutGuide(route));
}
function takeMeBack() {
  if (address.value) void router.push(address.value);
}

// --- Words -----------------------------------------------------------------------------------
const stepTitle = computed(() => {
  if (!def.value || !step.value) return '';
  if (step.value !== 2) return t(`guide.s.${def.value.id}.s${step.value}.title`);
  const a = answer.value;
  return t('guide.panel.lookAt', { title: t(a ? panelTitleKey(a) : 'causes.panel.title.likely') });
});
const stepBody = computed(() => {
  if (!def.value || !step.value) return '';
  if (step.value === 2) return t(causeBodyKey(def.value, answer.value));
  return t(`guide.s.${def.value.id}.s${step.value}.body`);
});
const stepTry = computed(() => {
  if (!def.value || !step.value) return null;
  if (step.value === 2 && !causeTryFits(def.value, answer.value)) return null;
  const key = `guide.s.${def.value.id}.s${step.value}.try`;
  return te(key) ? t(key) : null;
});
/** The one line said instead of a frame. */
const missingLine = computed(() =>
  finding.value === 'missing' ? t(plan.value?.missingKey ?? 'guide.panel.missing') : null,
);
const STEPS = [1, 2, 3, 4] as const;
const stepName = (n: number) =>
  n === 4 && def.value?.server ? t('guide.panel.step4Server') : t(`guide.panel.step${n}`);
const nextLabel = computed(() => (step.value ? t(`guide.panel.next${step.value}`) : ''));

// --- The bottom sheet ------------------------------------------------------------------------
const open = ref(true);
const sheet = ref<HTMLElement | null>(null);
let ro: ResizeObserver | null = null;
watch(
  [sheet, wide],
  ([el, isWide]) => {
    ro?.disconnect();
    const html = document.documentElement;
    if (!el || isWide) {
      sheetH.value = 0;
      html.classList.remove('guide-sheet');
      return;
    }
    html.classList.add('guide-sheet');
    const measure = () => {
      sheetH.value = el.offsetHeight;
      html.style.setProperty('--guide-sheet-h', `${el.offsetHeight}px`);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
  },
  { flush: 'post' },
);
onBeforeUnmount(() => ro?.disconnect());
</script>

<template>
  <template v-if="run && def && step">
    <aside
      ref="sheet"
      :class="
        wide
          ? 'flex w-[348px] flex-none flex-col gap-4 overflow-y-auto border-l border-border bg-surface-1 p-5'
          : 'fixed inset-x-0 bottom-0 z-[35] flex max-h-[60dvh] flex-col gap-3 overflow-y-auto rounded-t-card border-t border-border bg-surface-1 p-4 shadow-menu'
      "
      :aria-label="$t('guide.panel.label')"
      data-testid="guide-panel"
    >
      <div class="flex items-center gap-2">
        <span class="font-mono text-11 tracking-widest text-primary uppercase">{{
          wide ? $t('guide.panel.eyebrow') : $t('guide.panel.stepOf', { n: step })
        }}</span>
        <button
          type="button"
          class="ml-auto min-h-11 text-13 text-text-muted underline hover:text-text lg:min-h-0"
          data-testid="guide-all"
          @click="all"
        >
          {{ $t('guide.panel.all') }}
        </button>
        <button
          v-if="!wide"
          type="button"
          class="flex size-11 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text"
          :aria-label="open ? $t('guide.panel.collapse') : $t('guide.panel.expand')"
          :aria-expanded="open"
          data-testid="guide-fold"
          @click="open = !open"
        >
          <ChevronDown v-if="open" class="size-5" aria-hidden="true" />
          <ChevronUp v-else class="size-5" aria-hidden="true" />
        </button>
      </div>
      <h2 class="text-16 leading-snug font-bold text-text" data-testid="guide-title">
        {{ $t(`guide.s.${def.id}.title`) }}
      </h2>

      <template v-if="wide || open">
        <ol v-if="wide" class="flex flex-col gap-2.5" data-testid="guide-steps">
          <li
            v-for="n in STEPS"
            :key="n"
            :class="[
              'flex items-center gap-2.5 text-14',
              n === step ? 'font-semibold text-text' : n < step ? 'text-text' : 'text-text-subtle',
            ]"
            :aria-current="n === step ? 'step' : undefined"
          >
            <span
              :class="[
                'flex size-[22px] flex-none items-center justify-center rounded-full font-mono text-12 font-bold',
                n === step
                  ? 'bg-primary text-on-primary'
                  : n < step
                    ? 'bg-primary-soft text-primary'
                    : 'border border-border-strong text-text-subtle',
              ]"
            >
              <Check v-if="n < step" class="size-3" aria-hidden="true" />
              <template v-else>{{ n }}</template>
            </span>
            {{ stepName(n) }}
          </li>
        </ol>

        <div
          class="flex flex-col gap-2.5 rounded-card border border-primary-border bg-primary-soft p-4"
          data-testid="guide-step"
        >
          <p v-if="wide" class="font-mono text-11 text-text-muted uppercase">
            {{ $t('guide.panel.stepOf', { n: step }) }}
          </p>
          <p class="text-16 font-bold text-text" data-testid="guide-step-title">{{ stepTitle }}</p>
          <p
            v-if="onPage && missingLine"
            class="text-14 text-text"
            role="status"
            data-testid="guide-missing"
          >
            {{ missingLine }}
          </p>
          <template v-else>
            <p class="text-14 text-text" data-testid="guide-step-body">{{ stepBody }}</p>
            <p v-if="stepTry && onPage" class="text-13 text-text-muted" data-testid="guide-try">
              {{ stepTry }}
            </p>
          </template>
          <p
            v-if="!onPage"
            class="flex flex-wrap items-center gap-x-2 text-13 text-text-muted"
            data-testid="guide-away"
          >
            {{ $t('guide.panel.away') }}
            <button
              type="button"
              class="min-h-11 font-semibold text-link underline lg:min-h-0"
              data-testid="guide-take-me"
              @click="takeMeBack"
            >
              {{ $t('guide.panel.takeMe') }}
            </button>
          </p>
          <p
            v-else-if="finding === 'finding'"
            class="text-13 text-text-muted"
            role="status"
            data-testid="guide-finding"
          >
            {{ $t('guide.panel.finding') }}
          </p>
        </div>
      </template>

      <div :class="['flex gap-2.5', wide ? 'mt-auto' : '']">
        <button
          v-if="step > 1"
          type="button"
          class="inline-flex min-h-11 flex-none items-center justify-center rounded-control border border-border px-4 text-14 font-semibold text-text hover:bg-surface-2 lg:min-h-10"
          data-testid="guide-back"
          @click="back"
        >
          {{ $t('guide.panel.back') }}
        </button>
        <button
          type="button"
          class="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-control bg-primary px-4 text-14 font-semibold text-on-primary hover:bg-primary-hover lg:min-h-10"
          data-testid="guide-next"
          @click="next"
        >
          {{ nextLabel }}<ArrowRight class="size-4" aria-hidden="true" />
        </button>
      </div>
      <button
        v-if="wide || open"
        type="button"
        class="min-h-11 text-center text-13 text-text-muted underline hover:text-text lg:min-h-0"
        data-testid="guide-leave"
        @click="leave"
      >
        {{ $t('guide.panel.leave') }}
      </button>
    </aside>
    <GuideFrame
      v-if="target && finding === 'found'"
      :el="target"
      :label="$t('guide.panel.look', { n: step })"
      :bottom="sheetH"
      @lost="find"
    />
  </template>
</template>

<style>
/* A phone's bottom sheet: the content pane scrolls far enough that nothing hides under it. */
html.guide-sheet #main {
  padding-bottom: calc(var(--guide-sheet-h, 0px) + 1rem);
}
</style>
