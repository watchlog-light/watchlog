<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Copy, ExternalLink, MessageSquare, Plug } from '@lucide/vue';
import { computed } from 'vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ChatGptMark from '@/components/ui/ChatGptMark.vue';
import { useCopy } from '@/composables/useCopy';
import { addToClaude, connectToChatGpt } from '@/lib/connect';
import { useAuthStore } from '@/stores/auth';

// "Connect an AI app" (ADR-274, ADR-277): Claude and ChatGPT connect by address, with no token;
// the app signs in here. Shown under Connected apps (`compact`, beside the list) and as its empty
// state. On WatchLog Cloud, "Add to Claude" opens its listing in Claude's connector directory;
// "Connect to ChatGPT" opens the docs' steps until ChatGPT lists WatchLog. Claude's button has a
// neutral icon: Anthropic's terms don't allow its logo here (ADR-277). ChatGPT's has OpenAI's
// Blossom as OpenAI provides it.
const props = defineProps<{ url: string; compact?: boolean }>();
const copy = useCopy();
const auth = useAuthStore();
const claude = computed(() => addToClaude(props.url, auth.isCloud));
const chatgpt = computed(() => connectToChatGpt(props.url, auth.isCloud));
const BUTTON =
  'inline-flex h-9 min-w-0 items-center justify-center gap-2 rounded-control border border-border-strong bg-transparent px-4 text-14 font-semibold whitespace-nowrap text-text transition-colors hover:bg-surface-2 max-lg:h-11';
</script>

<template>
  <div
    :class="[
      'flex flex-col gap-4 rounded-card p-4 md:p-5',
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
        <h3 class="text-16 font-semibold text-text">{{ $t('connectedApps.connect.title') }}</h3>
        <p class="mt-0.5 text-14 leading-normal text-text-muted">
          {{ compact ? $t('connectedApps.connect.text') : $t('connectedApps.connect.empty') }}
        </p>
      </div>
    </div>
    <div class="grid gap-2 md:max-w-128 md:grid-cols-2">
      <a
        :href="claude.href"
        target="_blank"
        rel="noopener"
        :class="BUTTON"
        data-testid="add-to-claude"
      >
        <MessageSquare class="size-4 shrink-0" aria-hidden="true" />
        {{ $t('connectedApps.claude.action') }}
        <ExternalLink class="size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      </a>
      <a
        :href="chatgpt.href"
        target="_blank"
        rel="noopener"
        :class="BUTTON"
        data-testid="connect-chatgpt"
      >
        <ChatGptMark />
        {{ $t('connectedApps.chatgpt.action') }}
        <ExternalLink class="size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      </a>
    </div>
    <div class="flex flex-col gap-1.5">
      <span class="text-12 font-medium text-text-muted">{{
        $t('connectedApps.connect.address')
      }}</span>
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
    </div>
  </div>
</template>
