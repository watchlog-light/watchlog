<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { SEVERITY_DOT, SEVERITY_TEXT, type PanelOf, type Severity } from '@/lib/panels';
import { formatValue } from '@/lib/units';
import PanelLink from './PanelLink.vue';

// Items side by side, each with its rows (1.5: one upstream's servers, "10.0.3.12:3000 ·
// Answering"). A warning or critical item turns its border and dot; its state says what it is
// in words, so colour is never alone.
defineProps<{ panel: PanelOf<'cards'> }>();
type Item = PanelOf<'cards'>['items'][number];
type Row = Item['rows'][number];

const BORDER: Record<Severity, string> = {
  ok: 'border-border',
  info: 'border-border',
  warning: 'border-warning/50',
  critical: 'border-critical/50',
};
// The state's words: "Answering" reads green, a problem in its own colour.
const STATE_TEXT: Record<Severity, string> = {
  ok: 'text-ok-text',
  info: 'text-text-muted',
  warning: 'text-warning-text',
  critical: 'text-critical-text',
};
const shown = (r: Row) =>
  r.unit && typeof r.value === 'number' ? formatValue(r.value, r.unit) : (r.value ?? '–');
</script>

<template>
  <ul class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
    <li
      v-for="(c, i) in panel.items"
      :key="`${c.name}-${i}`"
      :class="[
        'flex min-w-0 flex-col rounded-control border bg-bg px-3.5 pt-3 pb-1',
        BORDER[c.severity ?? 'ok'],
      ]"
      data-testid="card"
      :data-card="c.name"
      :data-severity="c.severity ?? 'ok'"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span
          :class="['size-2 shrink-0 rounded-full', SEVERITY_DOT[c.severity ?? 'ok']]"
          aria-hidden="true"
        />
        <span class="min-w-0 truncate font-mono text-14 font-semibold text-text" :title="c.name">
          <PanelLink v-if="c.link" :link="c.link">{{ c.name }}</PanelLink>
          <template v-else>{{ c.name }}</template>
        </span>
        <span
          :class="['ml-auto shrink-0 text-12 font-semibold', STATE_TEXT[c.severity ?? 'info']]"
          data-testid="card-state"
          >{{ $t(c.state.key, c.state.values ?? {}) }}</span
        >
      </div>
      <p v-if="c.sub" class="mt-1 truncate text-12 text-text-muted" data-testid="card-sub">
        {{ $t(c.sub.key, c.sub.values ?? {}) }}
      </p>
      <dl class="mt-2 flex flex-col divide-y divide-border border-t border-border text-13">
        <div
          v-for="r in c.rows"
          :key="r.labelKey"
          class="flex items-baseline justify-between gap-3 py-2"
          data-testid="card-row"
        >
          <dt class="min-w-0 text-text-muted">{{ $t(r.labelKey) }}</dt>
          <dd
            :class="['min-w-0 truncate text-right tabular-nums', SEVERITY_TEXT[r.severity ?? 'ok']]"
            :data-severity="r.severity"
          >
            {{ r.text ? $t(r.text.key, r.text.values ?? {}) : shown(r) }}
          </dd>
        </div>
      </dl>
    </li>
  </ul>
</template>
