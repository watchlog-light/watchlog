<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Alert, CreateSilenceRequest } from '@watchlog/api-types';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import { silenceMatchersFor } from '@/lib/alerts';
import type { ProblemsItem } from '@/lib/problem-groups';
import { useToastStore } from '@/stores/toast';

// "Snooze" on a problem's card: the alerts' own silence (ADR-077), for the rule and the very
// thing, on every alert of the row.
const props = defineProps<{ items: ProblemsItem[]; clusterId: string }>();
const emit = defineEmits<{ snoozed: [] }>();
const { t } = useI18n();
const toast = useToastStore();
const DURATIONS = [60, 240, 1440, 10080] as const;
const busy = ref(false);

async function snooze(minutes: number) {
  busy.value = true;
  try {
    for (const p of props.items) {
      if (!p.rule?.id) continue;
      const alert = { rule: { id: p.rule.id }, cluster: { id: props.clusterId }, labels: p.labels };
      await api('/silences', {
        method: 'POST',
        body: {
          matchers: silenceMatchersFor(
            alert as unknown as Alert,
          ) as CreateSilenceRequest['matchers'],
          durationMinutes: minutes,
          comment: '',
        } satisfies CreateSilenceRequest,
      });
    }
    toast.show(t('problems.card.snoozed'));
    emit('snoozed');
  } catch {
    toast.show(t('problems.card.snoozeFailed'), 'warning');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger
      :disabled="busy"
      class="inline-flex min-h-11 items-center rounded-full bg-surface-2 px-4.5 text-14 font-medium text-text hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:opacity-60"
      data-testid="problem-snooze"
    >
      {{ $t('problems.card.snooze') }}
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        align="start"
        :side-offset="6"
        class="z-50 min-w-40 rounded-card border border-border bg-surface-2 p-1 shadow-menu"
      >
        <DropdownMenuItem
          v-for="d in DURATIONS"
          :key="d"
          class="flex cursor-pointer items-center rounded-control px-2 py-1.5 text-13 text-text outline-none data-[highlighted]:bg-surface-3 max-lg:min-h-11"
          :data-testid="`problem-snooze-${d}`"
          @select="snooze(d)"
        >
          {{ $t('alerts.silence.forDuration', { d: $t(`alerts.silence.durations.${d}`) }) }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
