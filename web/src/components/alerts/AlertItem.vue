<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { BellOff, Check, Clock, PauseCircle, Repeat, X } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import {
  channelWords,
  dayMonth,
  isMerged,
  membersShown,
  type QuietAlert,
} from '@/lib/quiet-alerts';
import type { Alert } from '@watchlog/api-types';
import { computed } from 'vue';
import TonePill from '@/components/kube/TonePill.vue';
import { alertScope, deliveryTone, isBreakIn, severityTone } from '@/lib/alerts';
import { since } from '@/lib/time';
import SilenceMenu from './SilenceMenu.vue';

// One alert (alerts redesign item 7): severity, what is wrong, where, why, how long,
// whether each channel got it, and Silence / Open.
const props = defineProps<{ alert: Alert; canSilence: boolean }>();
const emit = defineEmits<{ silenced: []; custom: [alert: Alert]; expected: [alert: QuietAlert] }>();
const { t } = useI18n();
// Quiet alerts: merged members, quiet since, the critical reminder, the messages sent.
const q = computed(() => props.alert as QuietAlert);
const merged = computed(() => isMerged(q.value));
const shown = computed(() => membersShown(q.value));
const hours = computed(() => Math.round((q.value.renotifySeconds ?? 14_400) / 3600));
const sent = computed(() => {
  const n = q.value.messagesSent;
  if (n === undefined) return null;
  const channels = channelWords(q.value.messageChannels ?? [], (c) =>
    t(`alerts.quiet.channel.${c}`, c),
  );
  return t('alerts.quiet.messages', { n, channels }, n);
});
const firingNow = computed(() => props.alert.state === 'firing');
const scope = computed(() => alertScope(props.alert));
const ICON = { ok: Check, critical: X, neutral: Clock } as const;
const TONE = {
  ok: 'text-ok-text',
  critical: 'text-critical-text',
  neutral: 'text-text-muted',
} as const;
</script>

<template>
  <li
    class="grid grid-cols-1 gap-3 border-t border-border px-4 py-3 first:border-t-0 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
    data-testid="alert-row"
  >
    <div>
      <TonePill
        :tone="alert.state === 'pending' ? 'neutral' : severityTone(alert.severity)"
        :label="
          alert.state === 'pending'
            ? $t('alerts.state.pending')
            : $t(`alerts.severity.${alert.severity}`)
        "
      />
    </div>
    <div class="min-w-0">
      <RouterLink
        :to="{ name: 'alert', params: { id: alert.id } }"
        class="font-medium text-text hover:underline"
        data-testid="alert-title"
      >
        {{ alert.title }}
      </RouterLink>
      <p v-if="merged" class="truncate text-13 text-text-muted" data-testid="alert-where">
        {{
          alert.labels.namespace
            ? $t('alerts.quiet.members.namespace', { namespace: '' }).trim()
            : $t('alerts.quiet.members.server', { node: '' }).trim()
        }}
        <code class="font-mono text-12 text-text">{{
          alert.labels.namespace ?? alert.labels.node
        }}</code>
        ·
        {{
          shown.more > 0
            ? $t('alerts.quiet.members.more', { names: shown.names, n: shown.more })
            : shown.names
        }}
      </p>
      <p v-else class="truncate text-13 text-text-muted" data-testid="alert-where">
        {{
          scope.type
            ? $t('alerts.scopeKind.serviceOf', { type: scope.type })
            : $t(`alerts.scopeKind.${scope.kind}`, scope.kind)
        }}
        <code class="font-mono text-12 text-text">{{ scope.name }}</code>
        <template v-if="scope.extra"> · {{ scope.extra }}</template>
        <template v-if="alert.podCount > 1">
          · {{ $t('alerts.pods', { n: alert.podCount }) }}</template
        >
      </p>
      <p
        v-if="alert.why"
        class="mt-1 font-mono text-12 break-words whitespace-pre-line text-text-subtle"
        data-testid="alert-why"
      >
        {{ alert.why }}
      </p>
      <p
        v-if="
          alert.silenced ||
          alert.flapping ||
          alert.held ||
          (firingNow && (q.quietSince || alert.severity === 'critical'))
        "
        class="mt-1 flex flex-wrap gap-3 text-12 text-text-muted"
      >
        <span
          v-if="firingNow && q.quietSince"
          class="inline-flex items-center gap-1"
          data-testid="quiet-mark"
        >
          <BellOff class="size-3.5" aria-hidden="true" />{{
            $t('alerts.quiet.quietSince', { date: dayMonth(q.quietSince) })
          }}
        </span>
        <span
          v-else-if="firingNow && alert.severity === 'critical' && q.reminder"
          class="inline-flex items-center gap-1"
          data-testid="critical-repeat"
        >
          <Clock class="size-3.5" aria-hidden="true" />{{
            isBreakIn(alert)
              ? $t('alerts.quiet.onlyNews')
              : $t('alerts.quiet.criticalRepeat', {
                  hours: $t('alerts.quiet.hours', { n: hours }, hours),
                })
          }}
        </span>
        <span v-if="firingNow && (q.quietSince || q.reminder)">{{ alert.rule.name }}</span>
        <span v-if="alert.silenced" class="inline-flex items-center gap-1" data-testid="silenced">
          <BellOff class="size-3.5" aria-hidden="true" />{{ $t('alerts.silenced') }}
        </span>
        <span v-if="alert.flapping" class="inline-flex items-center gap-1">
          <Repeat class="size-3.5" aria-hidden="true" />{{ $t('alerts.flapping') }}
        </span>
        <span v-if="alert.held" class="inline-flex items-center gap-1" data-testid="held">
          <PauseCircle class="size-3.5" aria-hidden="true" />{{ $t('alerts.heldMark') }}
          <template v-if="alert.heldBy"> · {{ $t('alerts.heldUnder') }}</template>
        </span>
      </p>
    </div>
    <div class="flex flex-col items-start gap-1.5 sm:items-end sm:text-right">
      <span class="font-mono text-12 text-text-muted tabular">{{ since(alert.startedAt) }}</span>
      <span v-if="sent" class="text-12 text-text-muted" data-testid="messages-sent">{{
        sent
      }}</span>
      <ul
        v-if="alert.deliveries.length"
        class="flex flex-wrap gap-2 text-12"
        data-testid="deliveries"
      >
        <li
          v-for="d in alert.deliveries"
          :key="d.channelId"
          :class="['inline-flex items-center gap-1', TONE[deliveryTone(d.status)]]"
          :title="d.error ?? $t(`alerts.delivery.${d.status}`)"
        >
          <component :is="ICON[deliveryTone(d.status)]" class="size-3.5" aria-hidden="true" />
          {{ d.name }}
          <span class="sr-only"
            >{{ $t(`alerts.delivery.${d.status}`) }}{{ d.error ? `: ${d.error}` : '' }}</span
          >
        </li>
      </ul>
      <div class="flex items-center gap-1.5">
        <button
          v-if="canSilence && firingNow && q.expectable"
          type="button"
          class="inline-flex h-7 items-center rounded-control border border-border-strong bg-surface-2 px-2.5 text-12 text-text hover:bg-surface-3 max-lg:h-11 max-lg:px-3.5 max-lg:text-13"
          data-testid="mark-expected"
          @click="emit('expected', q)"
        >
          {{ $t('alerts.quiet.expected') }}
        </button>
        <SilenceMenu
          v-if="canSilence && !alert.silenced && alert.state !== 'resolved'"
          :alert="alert"
          @silenced="emit('silenced')"
          @custom="emit('custom', alert)"
        />
        <RouterLink
          :to="{ name: 'alert', params: { id: alert.id } }"
          class="inline-flex h-7 items-center rounded-control px-2.5 text-12 text-text-muted hover:bg-surface-2 hover:text-text max-lg:h-11 max-lg:px-3.5 max-lg:text-13"
        >
          {{ $t('alerts.open') }}
        </RouterLink>
      </div>
    </div>
  </li>
</template>
