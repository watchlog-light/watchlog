<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { bigNumber, sevText, textValues, pluralOf } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// The status at the top of an application page (1.6, ADR-252; the design NginxNew): "Right
// now", one sentence in plain words, the cause, "See what broke" and the workload behind it,
// and four large numbers. Red-tinted when there is a finding; the same panel, calm, when not.
const props = defineProps<{ panel: PanelOf<'hero'> }>();
const emit = defineEmits<{ see: [target: string]; open: [] }>();
const { t } = useI18n();

const broken = computed(
  () => props.panel.severity === 'critical' || props.panel.severity === 'warning',
);
const MARK = '\u0000';
/** The cause's lines, each split around its bold name. */
const cause = computed(() =>
  (props.panel.cause ?? []).map((c) => {
    const v = textValues(c.values);
    const name = typeof v.name === 'string' ? v.name : null;
    const s = t(c.key, { ...v, ...(name ? { name: MARK } : {}) }, pluralOf(v));
    const [before, after] = name ? s.split(MARK) : [s, ''];
    return { before: before ?? '', name, after: after ?? '' };
  }),
);
const sentence = computed(() =>
  t(
    props.panel.sentence.key,
    textValues(props.panel.sentence.values),
    pluralOf(props.panel.sentence.values),
  ),
);
</script>

<template>
  <section
    :class="[
      'flex items-center gap-5 rounded-[22px] px-[30px] py-7 max-lg:flex-col max-lg:items-stretch max-md:px-5 max-md:py-6',
      broken ? 'app-hero-broken' : 'bg-page-panel shadow-page-panel',
    ]"
    :aria-label="$t('appPage.hero.label')"
    data-testid="hero"
    :data-state="broken ? 'broken' : 'healthy'"
  >
    <div class="flex min-w-0 flex-auto flex-col gap-2.5">
      <span
        :class="[
          'text-12 font-semibold tracking-[0.1em] uppercase',
          broken ? 'text-page-red-text' : 'text-page-green-text',
        ]"
        >{{ $t('appPage.hero.now') }}</span
      >
      <p
        class="text-[34px] leading-[1.15] font-bold tracking-[-0.02em] text-page-text max-md:text-[26px]"
        data-testid="hero-sentence"
      >
        {{ sentence }}
      </p>
      <p v-if="cause.length" class="max-w-[640px] text-16 leading-normal text-page-body">
        <template v-for="(c, i) in cause" :key="i"
          >{{ i ? ' ' : '' }}{{ c.before
          }}<b v-if="c.name" class="font-bold text-page-strong">{{ c.name }}</b
          >{{ c.after }}</template
        >
      </p>
      <div v-if="panel.target || panel.open" class="mt-1.5 flex flex-wrap gap-2.5">
        <button
          v-if="panel.target && broken"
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
    <dl
      class="flex shrink-0 max-lg:mt-2 max-md:grid max-md:grid-cols-2 max-md:gap-y-5"
      data-testid="hero-numbers"
    >
      <div
        v-for="(n, i) in panel.numbers"
        :key="n.id"
        :class="[
          'flex flex-col gap-0.5 border-l px-[26px] max-md:px-4',
          broken ? 'border-page-hero-hairline' : 'border-page-hairline',
          i % 2 === 0 ? 'max-md:border-l-0 max-md:pl-0' : '',
          i === 0 ? 'max-lg:border-l-0 max-lg:pl-0' : '',
        ]"
        :data-testid="`hero-number-${n.id}`"
      >
        <!-- A long label ("transactions/s · usually 51") wraps rather than squeezing the
             sentence until its buttons stack. -->
        <dt class="order-2 max-w-[10.5rem] text-13 leading-snug text-page-muted max-lg:max-w-none">
          {{ $t(n.labelKey)
          }}<template v-if="n.sub">
            · {{ $t(n.sub.key, textValues(n.sub.values), pluralOf(n.sub.values)) }}</template
          >
        </dt>
        <dd
          class="order-1 text-[38px] leading-[1.2] font-bold tracking-[-0.02em] tabular-nums max-md:text-[32px]"
          :style="{ color: sevText(n.severity) }"
        >
          {{ bigNumber(n.value, n.unit).n
          }}<span v-if="bigNumber(n.value, n.unit).u" class="text-20">{{
            bigNumber(n.value, n.unit).u
          }}</span
          ><span v-if="n.of" class="text-20 text-page-muted"> / {{ n.of }}</span>
        </dd>
      </div>
    </dl>
  </section>
</template>
