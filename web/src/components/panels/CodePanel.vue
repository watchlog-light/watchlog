<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import CodeBlock from '@/components/ui/CodeBlock.vue';
import type { PanelOf } from '@/lib/panels';

// Text to copy (1.5: Nginx's log_format line and the reload command): a line above it, the
// code with its copy button, a line below it. A setting can sit on the side with a link to
// change it (the client addresses kept), beside the code on wide screens and under it on
// narrow ones. The code keeps its lines as they are: a long one (log_format) scrolls sideways
// inside its box, never wraps (1.7), so what is copied is what is seen.
defineProps<{ panel: PanelOf<'code'> }>();
// A page of WatchLog's ("/settings/…") opens in place; anything else is outside.
const internal = (href: string) => href.startsWith('/') && !href.startsWith('//');
</script>

<template>
  <div
    :class="[
      'grid min-w-0 gap-3.5',
      panel.setting?.length ? 'lg:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)]' : '',
    ]"
  >
    <div class="flex min-w-0 flex-col gap-2.5">
      <p v-if="panel.lead" class="text-13 text-text" data-testid="code-lead">
        {{ $t(panel.lead.key, panel.lead.values ?? {}) }}
      </p>
      <CodeBlock
        :code="panel.code"
        :label="$t('integrations.panel.codeLabel')"
        data-testid="code-block"
      />
      <p v-if="panel.foot" class="text-12 text-text-muted" data-testid="code-foot">
        {{ $t(panel.foot.key, panel.foot.values ?? {}) }}
      </p>
    </div>
    <aside
      v-if="panel.setting?.length"
      class="flex min-w-0 flex-col self-start rounded-control border border-border bg-bg px-3.5 py-1"
      data-testid="code-setting"
    >
      <div
        v-for="s in panel.setting"
        :key="s.labelKey"
        class="flex flex-col gap-1 border-b border-border py-2.5 last:border-b-0"
        data-testid="setting-row"
      >
        <div class="flex items-baseline justify-between gap-3 text-13">
          <span class="min-w-0 text-text">{{ $t(s.labelKey) }}</span>
          <span class="shrink-0 font-medium text-text-muted">{{
            $t(s.value.key, s.value.values ?? {})
          }}</span>
        </div>
        <template v-if="s.link">
          <RouterLink
            v-if="internal(s.link.href)"
            :to="s.link.href"
            class="self-start text-13 font-semibold text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
            data-testid="setting-link"
            >{{ $t(s.link.key) }}</RouterLink
          >
          <a
            v-else
            :href="s.link.href"
            target="_blank"
            rel="noopener"
            class="self-start text-13 font-semibold text-primary hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
            data-testid="setting-link"
            >{{ $t(s.link.key) }}</a
          >
        </template>
      </div>
    </aside>
  </div>
</template>
