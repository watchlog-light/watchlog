<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import type { Chain, ChainLink, ChainNode } from '@/lib/cause-chain';
import { objectLink, openKey, say, type Line } from '@/lib/causes';
import CauseObjectLogo from './CauseObjectLogo.vue';
import { CHAIN_ICON } from './causeIcons';

// A probable cause as circles joined by lines (1.12.0, ADR-278), symptom first, where it
// starts last, with the connector words on the lines. `lg` is the panel's: a row from md up,
// a vertical list below it (nothing scrolls sideways at 320 px). `sm` is a Problems row's and
// Needs attention's: always a row of small circles, without links. One ordered list, with a
// step label for screen readers on each circle.
const props = withDefaults(
  defineProps<{
    chain: Chain;
    clusterId: string;
    size?: 'lg' | 'sm';
    /** The symptom's tint: the problem's severity. */
    severity?: 'critical' | 'warning';
    /** A resolved alert's likely cause ("Was likely"): the same row, toned down. */
    muted?: boolean;
  }>(),
  { size: 'lg', severity: 'critical', muted: false },
);
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const text = (l: string | Line) => (typeof l === 'string' ? l : say(tr, l));
const lg = computed(() => props.size === 'lg');
const likely = computed(() => props.chain.nodes.some((n) => n.root));

const CIRCLE: Record<ChainNode['tone'], string> = {
  symptom: '',
  middle: 'border-2 border-dashed border-border-strong',
  root: 'bg-info',
  possible: 'border-2 border-dashed border-warning/70',
  checks: 'border border-border-strong bg-surface-2',
};
const ICON: Record<ChainNode['tone'], string> = {
  symptom: '',
  middle: 'text-text-muted',
  root: 'text-bg',
  possible: 'text-warning-text',
  checks: 'text-text-muted',
};
const circle = (n: ChainNode) =>
  n.tone === 'symptom'
    ? props.severity === 'warning'
      ? 'border border-warning/60 bg-warning/10'
      : 'border border-critical/60 bg-critical/10'
    : CIRCLE[n.tone];
const icon = (n: ChainNode) =>
  n.tone === 'symptom'
    ? props.severity === 'warning'
      ? 'text-warning-text'
      : 'text-critical-text'
    : ICON[n.tone];

/** The line's look: dashed critical, into info, dashed warning, plain. */
const LINE: Record<ChainLink['kind'], string> = {
  failing: 'border-dashed border-critical/80',
  possible: 'border-dashed border-warning/70',
  neutral: 'border-solid border-border-strong',
  toRoot: '',
  none: '',
};

/** What a screen reader hears before each circle. */
function label(n: ChainNode, i: number): string {
  if (likely.value) return t('causes.panel.step', { n: i + 1 });
  if (n.tone === 'possible') {
    const k = props.chain.nodes.slice(0, i + 1).filter((x) => x.tone === 'possible').length;
    return t('causes.chain.lead', { n: k });
  }
  if (n.tone === 'checks') return t('causes.panel.checks');
  return t('causes.chain.symptom');
}
/**
 * How wide the row may grow: a circle's column and at most 18rem of line each, so a short
 * chain doesn't stretch its lines across a wide card.
 */
const rowMax = computed(() => {
  const drawn = props.chain.links.filter((l) => l.kind !== 'none').length;
  const gaps = props.chain.links.length - drawn;
  return `${props.chain.nodes.length * 13 + drawn * 18 + gaps}rem`;
});
const link = (n: ChainNode) =>
  lg.value && n.object ? objectLink(n.object, props.clusterId) : undefined;
</script>

<template>
  <div class="@container">
    <ol
      :class="[
        'flex',
        lg ? 'flex-col @2xl:flex-row @2xl:items-start @2xl:px-2 @2xl:pt-7' : 'flex-row items-start',
        muted ? 'opacity-70' : '',
      ]"
      :aria-label="$t('causes.panel.chain')"
      :style="lg ? { maxWidth: rowMax } : undefined"
      :data-size="size"
      data-testid="cause-chain"
    >
      <li
        v-for="(n, i) in chain.nodes"
        :key="i"
        :class="[
          lg
            ? 'grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 @2xl:flex @2xl:items-start'
            : 'flex items-start',
          i < chain.links.length && chain.links[i]!.kind !== 'none'
            ? lg
              ? '@2xl:min-w-0 @2xl:flex-1'
              : 'min-w-0 flex-1'
            : lg
              ? '@2xl:mr-4 @2xl:min-w-0 @2xl:shrink @2xl:last:mr-0'
              : 'mr-2 shrink-0 last:mr-0',
        ]"
        :data-tone="n.tone"
        :data-testid="n.tone === 'possible' ? 'cause-possible' : 'cause-step'"
      >
        <!-- The circle, and what is under it. -->
        <div
          :class="
            lg
              ? 'contents @2xl:flex @2xl:w-44 @2xl:min-w-0 @2xl:shrink @4xl:w-52 @2xl:flex-col @2xl:items-center @2xl:gap-1.5 @2xl:text-center'
              : [
                  'flex shrink-0 flex-col items-center gap-1 text-center',
                  chain.nodes.length > 2 ? 'w-20 @sm:w-28 @md:w-32' : 'w-28 @md:w-36',
                ]
          "
        >
          <span class="sr-only">{{ label(n, i) }}</span>
          <!-- Phones: the line runs on under the circle, beside its text, to the next one. -->
          <span
            :class="lg ? 'flex flex-col items-center self-stretch @2xl:contents' : 'contents'"
            aria-hidden="true"
          >
            <span
              :class="[
                'flex shrink-0 items-center justify-center rounded-full',
                lg ? 'size-14 @2xl:size-28' : 'size-11 @sm:size-13',
                circle(n),
              ]"
              data-testid="cause-circle"
              :data-icon="n.icon"
            >
              <component
                :is="CHAIN_ICON[n.icon]"
                :class="[lg ? 'size-6 @2xl:size-10' : 'size-4.5 @sm:size-5', icon(n)]"
                :stroke-width="1.8"
              />
            </span>
            <span
              v-if="lg && i < chain.links.length && chain.links[i]!.kind !== 'none'"
              :class="[
                'min-h-2 w-0 flex-1 border-l-2 @2xl:hidden',
                chain.links[i]!.kind === 'toRoot'
                  ? 'border-solid border-border-strong'
                  : LINE[chain.links[i]!.kind],
              ]"
            />
          </span>
          <div
            :class="
              lg
                ? 'flex min-w-0 flex-col gap-1 pb-3 @2xl:mt-3 @2xl:items-center @2xl:pb-0'
                : 'flex w-full min-w-0 flex-col items-center gap-0.5 wrap-anywhere'
            "
          >
            <!-- The logo flows with the name: a name on two lines stays centred with it. -->
            <span
              :class="[
                'min-w-0 font-semibold break-words text-text',
                n.nameSans ? '' : 'font-mono',
                lg ? 'text-14' : 'max-w-full text-12',
              ]"
              data-testid="cause-name"
            >
              <CauseObjectLogo
                v-if="lg && n.object"
                :object="n.object"
                class="mr-1.5 inline-block align-[-3px]"
              />{{ text(n.name) }}
            </span>
            <span
              v-if="n.fact"
              :class="[
                'leading-snug',
                lg ? 'text-14 text-text-muted' : 'line-clamp-2 text-12 text-text-muted',
                n.tone === 'possible' && lg ? 'text-text' : '',
              ]"
              data-testid="cause-fact"
              >{{ text(n.fact) }}</span
            >
            <span
              v-if="n.detail && lg"
              class="text-13 leading-snug text-text-muted"
              data-testid="cause-possible-fact"
              >{{ text(n.detail) }}</span
            >
            <span
              v-if="n.time"
              :class="[
                'font-mono tabular',
                lg ? 'text-12 text-text-muted' : 'text-12',
                !lg && n.root ? 'text-info-text' : 'text-text-muted',
              ]"
              >{{ text(n.time) }}</span
            >
            <span
              v-if="n.root && lg"
              class="inline-flex w-fit items-center rounded-full bg-info/15 px-2.5 py-0.5 text-12 font-semibold text-info-text"
              data-testid="cause-root"
              >{{ $t('causes.panel.root') }}</span
            >
            <RouterLink
              v-if="link(n)"
              :to="link(n)!"
              class="inline-flex min-h-6 w-fit items-center gap-1 text-12 text-text-muted hover:text-text hover:underline max-lg:min-h-11"
              data-testid="cause-link"
              >{{ $t(openKey(n.object!)) }} <ArrowRight class="size-3" aria-hidden="true"
            /></RouterLink>
          </div>
        </div>

        <!-- The line to the next circle, with its connector word. -->
        <div
          v-if="i < chain.links.length && chain.links[i]!.kind !== 'none'"
          :class="
            lg
              ? 'contents @2xl:relative @2xl:mt-[55px] @2xl:block @2xl:h-0.5 @2xl:min-w-12 @2xl:flex-1'
              : 'relative mx-1 mt-[21px] h-0.5 min-w-4 flex-1 @sm:mt-[25px]'
          "
          data-testid="cause-line"
          :data-kind="chain.links[i]!.kind"
        >
          <span
            :class="[
              'block',
              lg
                ? 'relative mx-auto min-h-10 w-0 @2xl:absolute @2xl:inset-0 @2xl:mx-0 @2xl:min-h-0 @2xl:w-auto'
                : 'absolute inset-0',
            ]"
            aria-hidden="true"
          >
            <span
              v-if="chain.links[i]!.kind === 'toRoot'"
              :class="[
                'absolute flex',
                lg
                  ? '-left-px h-full w-0.5 flex-col @2xl:inset-0 @2xl:left-0 @2xl:h-0.5 @2xl:w-full @2xl:flex-row'
                  : 'inset-0 flex-row',
              ]"
            >
              <span class="flex-1 bg-border-strong" />
              <span class="flex-1 bg-info" />
            </span>
            <span
              v-else
              :class="[
                'absolute',
                lg
                  ? '-left-px h-full border-l-2 @2xl:inset-x-0 @2xl:top-0 @2xl:left-0 @2xl:h-0 @2xl:border-t-2 @2xl:border-l-0'
                  : 'inset-x-0 top-0 h-0 border-t-2',
                LINE[chain.links[i]!.kind],
              ]"
            />
            <span
              v-if="chain.links[i]!.kind === 'failing'"
              :class="[
                'absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-critical/70 bg-surface-1',
                lg ? 'size-6.5' : 'size-4.5',
              ]"
            >
              <X :class="[lg ? 'size-3.5' : 'size-3', 'text-critical-text']" />
            </span>
          </span>
          <span
            v-if="lg && chain.links[i]!.word"
            class="self-center py-2 font-mono text-11 font-medium tracking-wider text-text-muted uppercase @2xl:absolute @2xl:inset-x-0 @2xl:-top-6.5 @2xl:py-0 @2xl:text-center"
            data-testid="cause-hop"
            >{{ $t(chain.links[i]!.word!) }}</span
          >
          <span v-else-if="lg" class="@2xl:hidden" />
        </div>
      </li>
    </ol>
  </div>
</template>
