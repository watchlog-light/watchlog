<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import {
  type AlertsSummary,
  hideNoChannel,
  needsChannel,
  noChannelHidden,
} from '@/lib/quiet-alerts';

// Quiet alerts: alerts are open and the organization has no channel, so nobody is told.
// "Add a channel" goes to Settings › Alert channels; "Not now" hides it for 7 days.
const props = defineProps<{ summary: AlertsSummary | null; now?: () => number }>();
const clock = () => (props.now ? props.now() : Date.now());
const hidden = ref(noChannelHidden(clock()));
const show = computed(() => needsChannel(props.summary) && !hidden.value);
function notNow() {
  hideNoChannel(clock());
  hidden.value = true;
}
</script>

<template>
  <section
    v-if="show"
    class="flex flex-wrap items-center gap-4 rounded-card border border-warning/40 bg-warning/10 px-4 py-3"
    data-testid="no-channel-banner"
  >
    <div class="min-w-0 flex-[1_1_320px]">
      <p class="text-14 font-semibold text-text">
        {{ $t('alerts.quiet.noChannel.title', { n: summary!.openNow }, summary!.openNow) }}
      </p>
      <p class="text-13 text-text-muted">{{ $t('alerts.quiet.noChannel.text') }}</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <RouterLink
        :to="{ name: 'settings', query: { tab: 'channels' } }"
        class="inline-flex h-9 items-center rounded-control bg-primary px-4 text-13 font-medium text-on-primary hover:bg-primary-hover max-lg:h-11"
        data-testid="no-channel-add"
      >
        {{ $t('alerts.quiet.noChannel.add') }}
      </RouterLink>
      <BaseButton variant="secondary" data-testid="no-channel-not-now" @click="notNow">
        {{ $t('alerts.quiet.noChannel.notNow') }}
      </BaseButton>
    </div>
  </section>
</template>
