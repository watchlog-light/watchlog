<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { bigNumber, clock, sevText, textValues } from '@/lib/app-page';
import { headlineLine } from '@/lib/causes';
import { formatDuration } from '@/lib/units';
import type { PanelOf } from '@/lib/panels';

// The status at the top of an application page (1.6, ADR-252; 1.23.1 the design
// right-now-box), one component for every application. With a problem: "Right now", since
// when, the buttons; the sentence at full width; the cause as up to three facts side by side
// (what happens and who causes it, its effect, when it began); the numbers in their own strip
// at the bottom. Healthy: one line, the last problem under it when one is kept (1.24.0), then
// the same numbers. Text and numbers never share a row, so nothing in the box takes its width
// from a sibling.
const props = defineProps<{ panel: PanelOf<'hero'> }>();
const emit = defineEmits<{ see: [target: string]; open: [] }>();
const { t, te } = useI18n();

const broken = computed(
  () => props.panel.severity === 'critical' || props.panel.severity === 'warning',
);

type Part = 'what' | 'effect' | 'when';
// A cause line's part, by its key after "hero.": the same names across applications. Any other
// line says what happens or who causes it.
const EFFECT = new Set([
  'lockWaiting',
  'fills',
  'waiting',
  'watermark',
  'answers503',
  'allBusy',
  'allBusyNoQueue',
  'evicted',
  'evictedSince',
]);
const WHEN = new Set(['after', 'afterRollout', 'since', 'sinceAfter', 'lastConsumer']);
const leafOf = (key: string) => {
  const i = key.indexOf('.hero.');
  return i < 0 ? '' : key.slice(i + 6);
};
const partOf = (key: string): Part =>
  EFFECT.has(leafOf(key)) ? 'effect' : WHEN.has(leafOf(key)) ? 'when' : 'what';

/**
 * The count a line's wording follows ("1 session waits | 2 sessions wait"): the first of its
 * counts, and only exactly 1 reads singular (0.5 keys a minute are plural).
 */
const COUNTS = ['n', 'count', 'instances', 'ready', 'days', 'lag', 'perMin', 'of'];
function countOf(values: Record<string, unknown> | undefined): number {
  const k = COUNTS.find((c) => values?.[c] !== undefined && values?.[c] !== null);
  return k && Number(values![k]) === 1 ? 1 : 2;
}

const MARK = '\u0000';
type Line = { before: string; name: string | null; after: string };
/** A text split around its bold name. */
function lineOf(key: string, values: Record<string, unknown> | undefined): Line {
  const v = textValues(values);
  const name = typeof v.name === 'string' ? v.name : null;
  const s = t(key, { ...v, ...(name ? { name: MARK } : {}) }, countOf(values));
  // A text without {name} (a card's detail line) has no name to draw.
  if (!name || !s.includes(MARK)) return { before: s, name: null, after: '' };
  const [before, after] = s.split(MARK);
  return { before: before ?? '', name, after: after ?? '' };
}

/** The cause's lines, each with its part; a line may have a shorter form for a card. */
const lines = computed(() =>
  (props.panel.cause ?? []).map((c) => {
    const leaf = leafOf(c.key);
    const card = leaf ? `${c.key.slice(0, -leaf.length)}card.${leaf}` : '';
    const short = card && te(card);
    return {
      part: partOf(c.key),
      text: lineOf(c.key, c.values),
      bold: short ? lineOf(card, c.values) : null,
      detail: short && te(`${card}Detail`) ? lineOf(`${card}Detail`, c.values) : null,
    };
  }),
);

/** Up to three facts, in the order what, effect, when; a part with no line is left out. */
const cards = computed(() => {
  const out: { part: Part; bold: Line; quiet: Line[] }[] = [];
  for (const part of ['what', 'effect', 'when'] as const) {
    const mine = lines.value.filter((l) => l.part === part);
    if (!mine.length) continue;
    const [first, ...rest] = mine;
    out.push({
      part,
      bold: first!.bold ?? first!.text,
      quiet: [...(first!.bold && first!.detail ? [first!.detail] : []), ...rest.map((l) => l.text)],
    });
  }
  // A cause of one part only is a sentence, said at full width.
  return out.length > 1 ? out : [];
});

const sentence = computed(() =>
  t(
    props.panel.sentence.key,
    textValues(props.panel.sentence.values),
    countOf(props.panel.sentence.values),
  ),
);

/** "since 12:35 · 5 min": the page's own start, else the "since" a cause line gives. */
const since = computed(() => {
  let at: number | null = typeof props.panel.since === 'number' ? props.panel.since : null;
  if (at === null)
    for (const c of props.panel.cause ?? []) {
      const leaf = leafOf(c.key);
      if ((leaf === 'since' || leaf === 'sinceAfter' || /Since$/.test(leaf)) && c.values) {
        const v = c.values.at;
        if (typeof v === 'number') {
          at = v;
          break;
        }
      }
    }
  if (at === null) return null;
  const now = Date.now() / 1000;
  return t('appPage.hero.since', { at: clock(at), for: formatDuration(Math.max(60, now - at)) });
});
const buttons = computed(() => !!props.panel.open || (broken.value && !!props.panel.target));

/**
 * "Last problem: <its headline>, 2 h ago, for 20 min" (1.24.0, ADR-325): the newest resolved
 * alert of this Application, its headline as stored when it fired (its rule's name without
 * one), linking to the alert.
 */
const last = computed(() => {
  const l = props.panel.last;
  if (!l || broken.value) return null;
  let what = l.name;
  if (l.headline) {
    const h = headlineLine({ headline: l.headline });
    what = h.plural === undefined ? t(h.key, h.values) : t(h.key, h.values, h.plural);
  }
  const now = Date.now() / 1000;
  return {
    alert: l.alert,
    what: what.replace(/\.\s*$/, ''),
    ago: formatDuration(Math.max(60, now - l.endedAt)),
    for: formatDuration(Math.max(1, l.for)),
  };
});
const hairline = computed(() =>
  broken.value ? 'border-page-hero-hairline' : 'border-page-hairline',
);
</script>

<template>
  <section
    :class="[
      'flex flex-col overflow-hidden rounded-[22px]',
      broken ? 'app-hero-broken' : 'bg-page-panel shadow-page-panel',
    ]"
    :aria-label="$t('appPage.hero.label')"
    data-testid="hero"
    :data-state="broken ? 'broken' : 'healthy'"
  >
    <div v-if="broken" class="flex flex-col gap-4 px-[30px] py-6 max-md:px-5 max-md:py-5">
      <div class="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
        <span
          class="inline-flex items-center gap-2 text-12 font-semibold tracking-[0.1em] text-page-red-text uppercase"
          ><span class="size-2 shrink-0 rounded-full bg-current" aria-hidden="true" />{{
            $t('appPage.hero.now')
          }}</span
        >
        <span v-if="since" class="text-13 text-page-muted" data-testid="hero-since">{{
          since
        }}</span>
        <div v-if="buttons" class="ml-auto flex flex-wrap gap-2.5">
          <button
            v-if="panel.target"
            type="button"
            class="app-cta"
            data-testid="see-what-broke"
            @click="emit('see', panel.target!)"
          >
            {{ $t('appPage.hero.see') }}
          </button>
          <button
            v-if="panel.open"
            type="button"
            class="app-secondary"
            data-testid="hero-open"
            @click="emit('open')"
          >
            {{ $t('appPage.hero.open', { name: panel.open.name }) }}
          </button>
        </div>
      </div>
      <p
        class="text-[30px] leading-[1.2] font-bold tracking-[-0.02em] text-page-text max-md:text-24"
        data-testid="hero-sentence"
      >
        {{ sentence }}
      </p>
      <ul v-if="cards.length" class="flex flex-wrap items-stretch gap-3" data-testid="hero-cards">
        <li
          v-for="c in cards"
          :key="c.part"
          class="flex min-w-0 flex-[1_1_220px] flex-col gap-1 rounded-xl border border-page-hero-hairline bg-page-bg px-4 py-3.5"
          :data-testid="`hero-card-${c.part}`"
        >
          <span class="text-11 font-semibold tracking-[0.12em] text-page-muted uppercase">{{
            $t(`appPage.hero.part.${c.part}`)
          }}</span>
          <span class="text-[15px] leading-snug font-semibold text-page-strong"
            >{{ c.bold.before }}{{ c.bold.name }}{{ c.bold.after }}</span
          >
          <span v-for="(q, i) in c.quiet" :key="i" class="text-13 leading-normal text-page-muted"
            >{{ q.before }}<b v-if="q.name" class="font-semibold text-page-body">{{ q.name }}</b
            >{{ q.after }}</span
          >
        </li>
      </ul>
      <p v-else-if="lines.length" class="text-16 leading-normal text-page-body">
        <template v-for="(l, i) in lines" :key="i"
          >{{ i ? ' ' : '' }}{{ l.text.before
          }}<b v-if="l.text.name" class="font-bold text-page-strong">{{ l.text.name }}</b
          >{{ l.text.after }}</template
        >
      </p>
    </div>
    <div v-else class="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 px-[30px] py-5 max-md:px-5">
      <span
        class="inline-flex items-center gap-2 text-12 font-semibold tracking-[0.1em] text-page-green-text uppercase"
        ><span class="size-2 shrink-0 rounded-full bg-current" aria-hidden="true" />{{
          $t('appPage.hero.now')
        }}</span
      >
      <p class="text-20 font-bold tracking-[-0.01em] text-page-text" data-testid="hero-sentence">
        {{ sentence }}
      </p>
      <p v-if="lines.length" class="text-14 text-page-muted">
        <template v-for="(l, i) in lines" :key="i"
          >{{ i ? ' ' : '' }}{{ l.text.before }}{{ l.text.name }}{{ l.text.after }}</template
        >
      </p>
      <button
        v-if="panel.open"
        type="button"
        class="app-secondary ml-auto"
        data-testid="hero-open"
        @click="emit('open')"
      >
        {{ $t('appPage.hero.open', { name: panel.open.name }) }}
      </button>
      <i18n-t
        v-if="last"
        keypath="appPage.hero.last"
        tag="p"
        scope="global"
        class="basis-full text-13 leading-normal text-page-muted"
        data-testid="hero-last"
      >
        <template #what
          ><RouterLink
            :to="{ name: 'alert', params: { id: last.alert } }"
            class="text-page-body underline decoration-page-hairline underline-offset-2 hover:decoration-current"
            data-testid="hero-last-link"
            >{{ last.what }}</RouterLink
          ></template
        >
        <template #ago>{{ last.ago }}</template>
        <template #for>{{ last.for }}</template>
      </i18n-t>
    </div>
    <!-- The numbers: their own strip, four in a row, two by two on a phone. -->
    <dl
      v-if="panel.numbers.length"
      :class="[
        'grid grid-cols-2 border-t md:auto-cols-fr md:grid-flow-col md:grid-cols-none',
        hairline,
      ]"
      data-testid="hero-numbers"
    >
      <div
        v-for="(n, i) in panel.numbers"
        :key="n.id"
        :class="[
          'flex min-w-0 flex-col gap-0.5 px-[22px] py-4 max-md:px-4',
          hairline,
          i > 0 ? 'md:border-l' : '',
          i % 2 === 1 ? 'max-md:border-l' : '',
          i >= 2 ? 'max-md:border-t' : '',
        ]"
        :data-testid="`hero-number-${n.id}`"
      >
        <dt class="order-2 text-13 leading-snug text-page-body">
          {{ $t(n.labelKey)
          }}<span
            v-if="n.sub"
            class="block text-12 text-page-faint"
            :data-testid="`hero-usual-${n.id}`"
            >{{ $t(n.sub.key, textValues(n.sub.values), countOf(n.sub.values)) }}</span
          >
        </dt>
        <dd
          class="order-1 text-[30px] leading-[1.2] font-bold tracking-[-0.02em] whitespace-nowrap tabular-nums max-md:text-26"
          :style="{ color: sevText(n.severity) }"
        >
          {{ bigNumber(n.value, n.unit).n
          }}<span v-if="bigNumber(n.value, n.unit).u" class="text-16 font-medium text-page-muted">{{
            bigNumber(n.value, n.unit).u
          }}</span
          ><span v-if="n.of" class="text-16 font-medium text-page-muted"> / {{ n.of }}</span>
        </dd>
      </div>
    </dl>
  </section>
</template>
