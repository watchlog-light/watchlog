<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Copy, ExternalLink, Plug } from '@lucide/vue';
import { computed } from 'vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { useCopy } from '@/composables/useCopy';
import { addToClaude } from '@/lib/connect';
import { useAuthStore } from '@/stores/auth';

// Connecting Claude or ChatGPT by address (ADR-274): no token, the app signs in here. Shown
// under Connected apps (`compact`, beside the list) and as its empty state. On WatchLog Cloud,
// "Add to Claude" opens its listing in Claude's connector directory.
const props = defineProps<{ url: string; compact?: boolean }>();
const copy = useCopy();
const auth = useAuthStore();
const claude = computed(() => addToClaude(props.url, auth.isCloud));
</script>

<template>
  <div
    :class="[
      'flex flex-col gap-3 rounded-card p-5',
      compact ? 'border border-border bg-surface-1' : 'border border-dashed border-border-strong',
    ]"
    data-testid="add-by-url"
  >
    <div class="flex items-start gap-3">
      <span
        class="flex size-10 shrink-0 items-center justify-center rounded-card border border-border bg-surface-2 text-text-muted"
        aria-hidden="true"
      >
        <Plug class="size-4.5" />
      </span>
      <div>
        <h3 class="text-16 font-semibold text-text">
          {{ compact ? $t('connectedApps.byUrl.title') : $t('connectedApps.empty.title') }}
        </h3>
        <p class="mt-0.5 text-14 text-text-muted">
          {{ compact ? $t('connectedApps.byUrl.text') : $t('connectedApps.empty.text') }}
        </p>
      </div>
    </div>
    <div class="flex items-stretch gap-2">
      <code
        class="flex min-w-0 flex-1 items-center rounded-control border border-border bg-bg px-3 py-2.5 font-mono text-13 break-all text-text"
        data-testid="mcp-url"
        >{{ url }}</code
      >
      <BaseButton variant="secondary" class="max-lg:h-11" @click="copy.copy(url)">
        <Copy class="size-3.5" aria-hidden="true" />
        <span aria-live="polite">{{
          copy.state.value === 'copied'
            ? $t('common.copied')
            : copy.state.value === 'failed'
              ? $t('common.copyFailed')
              : $t('common.copy')
        }}</span>
      </BaseButton>
    </div>
    <div class="mt-1 grid gap-4 md:grid-cols-2">
      <div class="flex flex-col gap-2">
        <h4 class="text-13 font-semibold text-text">Claude</h4>
        <p class="text-13 leading-normal text-text-muted">
          {{
            claude.directory
              ? $t('connectedApps.claude.directoryText')
              : $t('connectedApps.claude.text')
          }}
        </p>
        <a
          :href="claude.href"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-9 items-center gap-2 self-start rounded-control bg-page-cta px-3.5 text-13 font-semibold text-page-on-cta hover:opacity-90 max-lg:min-h-11"
          data-testid="add-to-claude"
        >
          {{ $t('connectedApps.claude.action') }}
          <ExternalLink class="size-3.5" aria-hidden="true" />
        </a>
      </div>
      <div class="flex flex-col gap-2">
        <h4 class="text-13 font-semibold text-text">ChatGPT</h4>
        <ol
          class="list-decimal pl-4.5 text-13 leading-normal text-text-muted"
          data-testid="chatgpt-steps"
        >
          <li>{{ $t('connectedApps.chatgpt.step1') }}</li>
          <li>{{ $t('connectedApps.chatgpt.step2') }}</li>
          <li>{{ $t('connectedApps.chatgpt.step3') }}</li>
        </ol>
      </div>
    </div>
  </div>
</template>
