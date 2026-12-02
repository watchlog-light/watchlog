<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { clock, pluralOf, textValues } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// Why requests fail (1.6, ADR-252; the design's causes): one proportional bar, then each
// cause as its share, a title in plain words, one sentence and the error log's own words in
// faint mono. When nothing fails: one calm line, no empty chart.
type Causes = PanelOf<'causes'>;
const props = defineProps<{
  panel: Causes;
  window: [number, number];
  /** A cause's short name in the "everything else" line, from the application's definition. */
  shortKey: (id: string) => string;
}>();
const emit = defineEmits<{ open: [id: string] }>();
const { t, te } = useI18n();

const segColor = (it: Causes['items'][number], i: number) =>
  it.severity === 'critical'
    ? i === 0
      ? 'var(--page-red)'
      : 'var(--page-red-deep)'
    : it.severity === 'warning'
      ? 'var(--page-amber)'
      : 'var(--page-neutral)';
const shareColor = (s: string) =>
  s === 'critical'
    ? 'var(--page-red-text)'
    : s === 'warning'
      ? 'var(--page-amber)'
      : 'var(--page-muted)';
const pct = (x: number) => `${x < 0.01 ? '<1' : Math.round(x * 100)}%`;

const MARK = '\u0000';
const items = computed(() =>
  props.panel.items.map((it, i) => {
    const v = it.text.values ?? {};
    let text: { before: string; name: string | null; after: string };
    if (it.id === 'rest') {
      const ids = String(v.causes ?? '')
        .split(',')
        .filter(Boolean);
      text = {
        before: t('appPage.causes.rest', {
          list: ids.map((c) => t(props.shortKey(c))).join(', '),
        }),
        name: null,
        after: '',
      };
    } else {
      // The value drawn bold: `upstream` (Nginx), else `name`.
      const key = typeof v.upstream === 'string' && v.upstream ? 'upstream' : 'name';
      const name = typeof v[key] === 'string' && v[key] ? (v[key] as string) : null;
      const s = t(it.text.key, { ...v, ...(name ? { [key]: MARK } : {}) }, pluralOf(v));
      const has = !!name && s.includes(MARK);
      const [before, after] = has ? s.split(MARK) : [s, ''];
      text = { before: before ?? '', name: has ? name : null, after: after ?? '' };
    }
    // A part that isn't a key is the evidence itself ("3 of 4 replicas"), shown as is.
    const phrase = it.phrase
      .split('|')
      .map((k) => (te(k) ? t(k) : k))
      .join(' · ');
    const parts = [phrase];
    if (it.perMinute !== null && it.id !== 'rest')
      parts.push(t('appPage.causes.perMinute', { n: it.perMinute.toLocaleString('en') }));
    if (it.since !== null && it.id !== 'rest')
      parts.push(
        it.since <= props.window[0] + 600
          ? t('appPage.causes.allRange')
          : t('appPage.causes.since', { at: clock(it.since) }),
      );
    return { it, i, text, line: parts.join(' · ') };
  }),
);
</script>

<template>
  <div class="rounded-[18px] bg-page-panel px-3 pt-3.5 pb-2 shadow-page-panel" data-testid="causes">
    <p
      v-if="!panel.items.length"
      class="px-2.5 py-2.5 text-14 text-page-muted"
      data-testid="causes-quiet"
    >
      {{ $t(panel.quiet?.key ?? 'appPage.causes.quiet') }}
    </p>
    <template v-else>
      <div
        class="mx-2.5 mt-1 mb-1.5 flex h-2.5 gap-0.5 overflow-hidden rounded-[5px]"
        aria-hidden="true"
      >
        <span
          v-for="c in items"
          :key="c.it.id"
          :style="{ flex: c.it.share, background: segColor(c.it, c.i) }"
        />
      </div>
      <button
        v-for="c in items"
        :key="c.it.id"
        type="button"
        class="flex w-full items-start gap-3.5 rounded-[12px] px-2.5 py-3 text-left hover:bg-page-raised disabled:hover:bg-transparent"
        :disabled="!c.it.link"
        data-testid="cause"
        :data-id="c.it.id"
        :data-severity="c.it.severity"
        @click="emit('open', c.it.id)"
      >
        <span
          class="w-[52px] shrink-0 text-20 font-bold tabular-nums"
          :style="{ color: shareColor(c.it.severity) }"
          >{{ pct(c.it.share) }}</span
        >
        <span class="flex min-w-0 flex-auto flex-col gap-[3px]">
          <span class="text-[15px] font-semibold text-page-text">{{
            $t(c.it.title.key, textValues(c.it.title.values), pluralOf(c.it.title.values))
          }}</span>
          <span class="text-13 leading-[1.45] text-page-muted"
            >{{ c.text.before
            }}<b v-if="c.text.name" class="font-bold text-page-text">{{ c.text.name }}</b
            >{{ c.text.after }}</span
          >
          <span class="truncate font-mono text-12 text-page-faint">{{ c.line }}</span>
        </span>
      </button>
    </template>
  </div>
</template>
