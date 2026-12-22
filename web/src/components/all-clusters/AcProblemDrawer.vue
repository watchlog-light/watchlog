<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ChevronRight, Hexagon, Server, X } from '@lucide/vue';
import type { AllClustersProblem } from '@watchlog/api-types';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';
import { computed, inject } from 'vue';
import { subjectLink } from '@/lib/all-clusters-board';
import { serviceName } from '@/lib/applications';
import { PORTAL_TO } from '@/lib/portal';
import { useAuthStore } from '@/stores/auth';

// A problem, opened from All clusters and fleets (1.9.0, the design ProblemDrawer): what it is,
// its likely cause, the alerts it groups and where to look. From the right, the page dimmed;
// Esc closes, focus stays inside and returns where it was (reka's dialog, as AppDrawer).
const props = defineProps<{
  problem: AllClustersProblem;
  headline: string;
  age: (iso: string | null | undefined) => string;
}>();
const open = defineModel<boolean>('open', { required: true });
const auth = useAuthStore();

const p = computed(() => props.problem);
const cluster = computed(() => p.value.places[0]!.cluster);
const subjectChip = computed(() => {
  const s = p.value.subject;
  if (!s) return null;
  const type = s.kind === 'application' && s.type ? serviceName(s.type) : s.type;
  return [type, s.name].filter(Boolean).join(' · ');
});
/**
 * The likely cause's sentence when there is one (the headline differs from the title); else
 * what the alert measured (its "why"), under its own label: never a measurement as a cause.
 */
const hasCause = computed(() => props.headline !== p.value.title);
const cause = computed(() => (hasCause.value ? props.headline : p.value.why));
/** Silencing is a change: not for viewers, never in the demo (auth.canManage). */
const silenceKey = computed(() =>
  p.value.alerts.length === 1
    ? 'allClusters.board.drawer.silenceOne'
    : p.value.alerts.length === 2
      ? 'allClusters.board.drawer.silenceTwo'
      : 'allClusters.board.drawer.silenceAll',
);
const canSilence = computed(() => auth.canManage && !auth.demoMode && !!p.value.alerts[0]);
/** Vitals' map in full screen (1.15.3): the drawer opens inside it, or it would be hidden. */
const portalTo = inject(PORTAL_TO, null);
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal :to="portalTo ?? 'body'">
      <DialogOverlay class="fixed inset-0 z-40 bg-page-scrim" />
      <DialogContent
        class="fixed inset-y-0 right-0 z-50 flex w-full flex-col gap-5 overflow-y-auto border-l border-border bg-surface-1 px-7 py-6 text-text outline-none md:w-[560px] max-md:px-4"
        data-testid="ac-drawer"
      >
        <div class="flex items-center gap-3">
          <span class="text-14 font-semibold text-text">{{
            $t(`allClusters.status.${p.severity}`)
          }}</span>
          <span class="text-14 text-text-muted">{{
            $t('allClusters.board.fix.started', { age: age(p.since) })
          }}</span>
          <DialogClose
            class="ml-auto grid size-9 place-items-center rounded-control border border-border text-text-muted hover:text-text"
            :aria-label="$t('common.close')"
            data-testid="ac-drawer-close"
          >
            <X class="size-4" aria-hidden="true" />
          </DialogClose>
        </div>
        <div class="flex flex-col gap-3">
          <DialogTitle class="text-20 leading-snug font-semibold text-text">{{
            headline
          }}</DialogTitle>
          <div class="flex flex-wrap gap-2 text-12 text-text-muted">
            <span
              class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-border px-2"
              ><component
                :is="cluster.kind === 'server' ? Server : Hexagon"
                class="size-3.5"
                aria-hidden="true"
              />{{ cluster.name }}</span
            >
            <span
              v-if="subjectChip"
              class="inline-flex h-7 items-center rounded-[6px] border border-border px-2"
              >{{ subjectChip }}</span
            >
          </div>
        </div>
        <DialogDescription v-if="cause" as="div" class="rounded-[10px] border border-border p-4">
          <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
            $t(hasCause ? 'allClusters.board.drawer.cause' : 'allClusters.board.drawer.measured')
          }}</span>
          <p class="mt-2 text-14 text-text">{{ cause }}</p>
        </DialogDescription>
        <DialogDescription v-else class="sr-only">{{ p.title }}</DialogDescription>

        <div class="flex flex-col gap-2">
          <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
            $t('allClusters.board.drawer.alerts', { n: p.alerts.length })
          }}</span>
          <ul class="flex flex-col rounded-[10px] border border-border">
            <li
              v-for="a in p.alerts"
              :key="a.id"
              class="border-b border-border last:border-b-0"
              data-testid="ac-drawer-alert"
            >
              <RouterLink
                :to="{ name: 'alert', params: { id: a.id }, query: { cluster: a.cluster.id } }"
                class="flex items-center gap-3 px-4 py-3 text-14 hover:bg-surface-2"
              >
                <span class="size-1.5 flex-none rounded-full bg-text-subtle" aria-hidden="true" />
                <span class="min-w-0 flex-1 text-text">{{ a.title }}</span>
                <span class="font-mono text-12 text-text-muted">{{ age(a.since) }}</span>
              </RouterLink>
            </li>
          </ul>
          <p
            v-if="p.alerts.length > 1"
            class="text-13 text-text-muted"
            data-testid="ac-drawer-share"
          >
            {{ $t('allClusters.board.drawer.share') }}
          </p>
        </div>

        <div v-if="p.where.length" class="flex flex-col gap-1">
          <span class="text-11 font-semibold tracking-wide text-text-muted uppercase">{{
            $t('allClusters.board.drawer.where')
          }}</span>
          <RouterLink
            v-for="w in p.where"
            :key="`${w.kind}:${w.namespace ?? ''}/${w.name}`"
            :to="subjectLink(w)"
            class="inline-flex min-h-11 items-center gap-1.5 text-14 text-text hover:underline"
            data-testid="ac-drawer-where"
          >
            {{ w.name }}
            <span class="text-text-muted">· {{ $t(`allClusters.board.kind.${w.kind}`) }}</span>
            <ChevronRight class="size-4 text-text-muted" aria-hidden="true" />
          </RouterLink>
        </div>

        <div class="mt-auto flex flex-wrap gap-3 border-t border-border pt-4">
          <RouterLink
            v-if="p.subject"
            :to="subjectLink(p.subject)"
            class="inline-flex min-h-11 items-center rounded-control bg-text px-4 text-14 font-semibold text-bg hover:opacity-90"
            data-testid="ac-drawer-open"
            >{{ $t('allClusters.board.drawer.open', { name: p.subject.name }) }}</RouterLink
          >
          <RouterLink
            v-if="canSilence"
            :to="{ name: 'alert', params: { id: p.alerts[0]!.id } }"
            class="inline-flex min-h-11 items-center rounded-control border border-border px-4 text-14 font-semibold text-text hover:bg-surface-2"
            data-testid="ac-drawer-silence"
            >{{ $t(silenceKey, { n: p.alerts.length }) }}</RouterLink
          >
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
