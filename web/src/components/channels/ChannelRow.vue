<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { AlertChannel, ChannelTestResult } from '@watchlog/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '@/api/client';
import TonePill from '@/components/kube/TonePill.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import { channelState, STATE_TONE } from '@/lib/channels';
import { formatDateTime } from '@/lib/format';
import type { Tone } from '@/lib/kube';
import { useToastStore } from '@/stores/toast';

// One alert channel inside its type's card (ADR-080): what it sends to, whether its
// last delivery worked, "Send test" and what it said, and Delete, which asks first (ADR-219).
const props = defineProps<{ channel: AlertChannel; detail: string; canManage: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();

const testing = ref(false);
const result = ref<ChannelTestResult | null>(null);
const asking = ref(false);
/** Deleted: the row goes at once, before the list is loaded again. */
const gone = ref(false);
const toast = useToastStore();

const status = computed<{ tone: Tone; label: string }>(() => {
  const state = channelState(props.channel);
  return { tone: STATE_TONE[state], label: t(`channels.status.${state}`) };
});
// A failed test's text goes once a later message got through: the row says "Working" then.
watch(
  () => props.channel.lastSentAt,
  () => {
    if (result.value && !result.value.ok && !props.channel.lastError) result.value = null;
  },
);

async function test() {
  testing.value = true;
  try {
    result.value = await api<ChannelTestResult>(`/alert-channels/${props.channel.id}/test`, {
      method: 'POST',
    });
  } catch (err) {
    result.value = {
      ok: false,
      error:
        err instanceof ApiError && err.status === 429
          ? t('channels.errors.rateLimited')
          : t('channels.errors.test'),
    };
  } finally {
    testing.value = false;
    emit('changed');
  }
}

// Quiet alerts: the weekly summary of open warnings, on for email, Telegram and Slack (never
// webhooks). Changed at once; the switch goes back when the server refuses.
const hasWeekly = computed(() => props.channel.type !== 'webhook');
const weekly = ref((props.channel as { weeklySummary?: boolean }).weeklySummary ?? true);
watch(
  () => (props.channel as { weeklySummary?: boolean }).weeklySummary,
  (v) => {
    if (v !== undefined) weekly.value = v;
  },
);
async function setWeekly(on: boolean) {
  weekly.value = on;
  try {
    await api(`/alert-channels/${props.channel.id}`, {
      method: 'PATCH',
      body: { weeklySummary: on },
    });
    emit('changed');
  } catch {
    weekly.value = !on;
    toast.show(t('alerts.quiet.weekly.failed'), 'warning');
  }
}

/** After the dialog's yes; throws when the server refused, and the row then stays. */
async function remove() {
  await api(`/alert-channels/${props.channel.id}`, { method: 'DELETE' });
  gone.value = true;
  toast.show(t('channels.deleted', { name: props.channel.name }));
  emit('changed');
}
</script>

<template>
  <li
    v-if="!gone"
    class="flex min-w-0 flex-col gap-1.5 border-t border-border py-2.5 first:border-t-0"
    data-testid="channel-row"
  >
    <div class="flex flex-wrap items-center gap-2">
      <div class="min-w-0 flex-1">
        <p class="truncate text-14 font-medium text-text">{{ channel.name }}</p>
        <p class="truncate text-12 text-text-muted">
          {{ detail }}
          <template v-if="channel.lastSentAt">
            · {{ $t('channels.lastSent', { at: formatDateTime(channel.lastSentAt) }) }}
          </template>
        </p>
      </div>
      <TonePill v-bind="status" />
      <template v-if="canManage">
        <BaseButton variant="ghost" :loading="testing" data-testid="send-test" @click="test">
          {{ $t('channels.test') }}
        </BaseButton>
        <BaseButton variant="ghost" data-testid="delete-channel" @click="asking = true">
          {{ $t('common.delete') }}
        </BaseButton>
      </template>
    </div>
    <div
      v-if="hasWeekly"
      class="flex flex-wrap items-center gap-2 text-13"
      data-testid="weekly-summary"
    >
      <ToggleSwitch
        v-if="canManage"
        :model-value="weekly"
        data-testid="weekly-summary-switch"
        @update:model-value="setWeekly"
      >
        {{ $t('alerts.quiet.weekly.label') }}
      </ToggleSwitch>
      <span v-else class="text-text-muted">
        {{ $t('alerts.quiet.weekly.label') }}: {{ weekly ? $t('common.on') : $t('common.off') }}
      </span>
      <span class="text-12 text-text-subtle">{{ $t('alerts.quiet.weekly.help') }}</span>
    </div>
    <p
      v-if="result"
      :class="['min-w-0 text-13 wrap-anywhere', result.ok ? 'text-text' : 'text-critical-text']"
      role="status"
      data-testid="test-result"
    >
      {{ result.ok ? $t('channels.testOk') : $t('channels.testFailed', { error: result.error }) }}
    </p>
    <p
      v-else-if="channel.lastError"
      class="min-w-0 text-12 wrap-anywhere text-critical-text"
      data-testid="last-error"
    >
      {{
        $t('channels.lastError', {
          error: channel.lastError,
          at: formatDateTime(channel.lastErrorAt!),
        })
      }}
    </p>
    <ConfirmDialog
      v-if="asking"
      v-model:open="asking"
      :title="$t('channels.deleteTitle')"
      :subject="channel.name"
      :lines="[
        $t('channels.deleteBody'),
        $t('channels.deleteRules', { n: channel.ruleCount }, channel.ruleCount),
      ]"
      :confirm-label="$t('channels.deleteConfirm')"
      :action="remove"
      testid="delete-channel"
    />
  </li>
</template>
