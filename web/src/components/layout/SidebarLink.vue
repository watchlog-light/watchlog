<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Component } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import type { NavBadge } from '@/lib/certs-jobs';
import { LEARNING_DAYS } from '@/lib/what-changed-learning';
import type { CountTone } from '@/lib/sidebar';

// One page in the sidebar (1.15.0: the top, a group, the end, the collapsed rail): its icon and
// name, and what stands beside it. A count (Uptime's down monitors and Applications' problems in
// red, Problems and Alerts quiet), Certificates' and Scheduled jobs' badge, Egress' new
// destinations, What changed's learning day, or the "Pro" chip. Collapsed, the name is for
// screen readers and the tooltip; counts sit on the icon's corner.
defineProps<{
  to: RouteLocationRaw;
  icon: Component;
  label: string;
  current: boolean;
  collapsed?: boolean;
  drawer?: boolean;
  title?: string;
  testid?: string;
  count?: { n: number; tone: CountTone; sr: string; testid: string } | null;
  badge?: (NavBadge & { sr: string }) | null;
  fresh?: number;
  learningDay?: number;
  pro?: boolean;
  /** The "Pro" chip's test id: Vitals' has its own. */
  proTestid?: string;
  /** Get started's "0 of 3" (ADR-311). */
  progress?: { text: string; sr: string } | null;
}>();
</script>

<template>
  <RouterLink v-slot="{ href, navigate }" :to="to" custom>
    <a
      :href="href"
      :title="title"
      :aria-current="current ? 'page' : undefined"
      :data-testid="testid"
      :class="[
        'relative flex items-center gap-3 rounded-control px-2.5 text-14 transition-colors',
        drawer ? 'h-11' : 'h-9',
        current
          ? 'bg-surface-2 font-medium text-text before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary'
          : 'text-text-muted hover:bg-surface-2 hover:text-text',
      ]"
      @click="navigate"
    >
      <component :is="icon" class="size-4.5 shrink-0" aria-hidden="true" />
      <span :class="collapsed ? 'sr-only' : 'min-w-0 truncate'">{{ label }}</span>
      <span
        v-if="progress && !collapsed"
        data-testid="nav-progress"
        class="ml-auto flex h-5 items-center rounded-full border border-primary-border px-2 font-mono text-12 whitespace-nowrap text-ok-text"
      >
        <span class="sr-only">{{ progress.sr }}</span>
        <span aria-hidden="true">{{ progress.text }}</span>
      </span>
      <span
        v-else-if="count && count.n > 0"
        :data-testid="count.testid"
        :data-tone="count.tone"
        :class="[
          'flex items-center justify-center rounded-full font-mono text-12 tabular-nums',
          count.tone === 'crit'
            ? 'bg-critical/15 text-critical-text'
            : collapsed
              ? 'bg-surface-3 text-text'
              : 'text-text-muted',
          collapsed ? 'absolute -top-0.5 right-0.5 h-4 min-w-4 px-1' : 'ml-auto h-5 min-w-5 px-1.5',
        ]"
      >
        <span class="sr-only">{{ count.sr }}</span>
        <span aria-hidden="true">{{ count.n }}</span>
      </span>
      <span
        v-else-if="badge"
        data-testid="nav-badge"
        :data-tone="badge.tone"
        :title="badge.sr"
        :class="[
          'flex items-center justify-center rounded-full font-semibold',
          badge.tone === 'crit'
            ? collapsed
              ? 'bg-critical'
              : 'bg-critical/15 text-critical-text'
            : collapsed
              ? 'bg-warning'
              : 'bg-warning/15 text-warning-text',
          collapsed ? 'absolute top-1 right-1 size-2' : 'ml-auto h-5 min-w-5 px-1.5 text-12',
        ]"
      >
        <span class="sr-only">{{ badge.sr }}</span>
        <span v-if="!collapsed" aria-hidden="true">{{ badge.count }}</span>
      </span>
      <span
        v-else-if="fresh && fresh > 0"
        data-testid="nav-new"
        :class="[
          'flex h-5 items-center justify-center rounded-full bg-warning/15 px-1.5 text-12 font-semibold whitespace-nowrap text-warning-text',
          collapsed ? 'absolute -top-0.5 right-0.5 h-4 min-w-4 px-1' : 'ml-auto',
        ]"
      >
        <span class="sr-only">{{ $t('nav.newDestinations', { n: fresh }) }}</span>
        <span aria-hidden="true">{{ collapsed ? fresh : $t('nav.newShort', { n: fresh }) }}</span>
      </span>
      <span
        v-if="learningDay && learningDay > 0"
        data-testid="nav-learning"
        :class="[
          'flex items-center gap-1.5 text-12 font-medium whitespace-nowrap text-text-muted',
          collapsed ? 'absolute top-1 right-1' : 'ml-auto',
        ]"
      >
        <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
        <span class="sr-only">{{
          $t('nav.learning', { day: learningDay, days: LEARNING_DAYS })
        }}</span>
        <span v-if="!collapsed" aria-hidden="true">{{
          $t('nav.learningShort', { day: learningDay, days: LEARNING_DAYS })
        }}</span>
      </span>
      <span
        v-if="pro && !collapsed"
        :data-testid="proTestid ?? 'nav-pro'"
        class="ml-auto inline-flex h-5 shrink-0 items-center rounded-full border border-pro/50 px-1.5 text-12 font-semibold text-pro-text"
        >{{ $t('nav.pro') }}</span
      >
    </a>
  </RouterLink>
</template>
