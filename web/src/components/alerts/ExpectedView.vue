<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { BadgeCheck } from '@lucide/vue';
import type { Cluster } from '@watchlog/api-types';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import { useLoader } from '@/composables/useLoader';
import { formatWhen } from '@/lib/format';
import { type ExpectedItem, whoMarked } from '@/lib/quiet-alerts';
import { useToastStore } from '@/stores/toast';

// Alerts › Expected (quiet alerts): what is marked expected, read from GET /egress/expected,
// the same list the Egress page shows; with who marked it, why, and for what.
const props = defineProps<{ clusters: Cluster[]; canManage: boolean; now?: number }>();
const { t } = useI18n();
const toast = useToastStore();

const list = useLoader(async () => {
  const per = await Promise.all(
    props.clusters.map(async (c) => {
      const r = await api<{ items: ExpectedItem[] }>(
        `/egress/expected?cluster=${encodeURIComponent(c.id)}`,
      );
      return r.items.map((e) => ({ ...e, cluster: c }));
    }),
  );
  return per.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
});
onMounted(list.load);
const items = computed(() => list.data.value ?? []);
const removing = ref<string | null>(null);

function forWhat(e: ExpectedItem): string {
  if (e.sources?.length) return t('alerts.quiet.expectedTab.scopeSources', { n: e.sources.length });
  if (e.scope?.node) return t('alerts.quiet.expectedTab.scopeNode', { node: e.scope.node });
  if (e.scope?.namespace) {
    return t('alerts.quiet.expectedTab.scopeNamespace', { namespace: e.scope.namespace });
  }
  if (e.source) return Object.values(e.source).filter(Boolean).join('/');
  return t('alerts.quiet.expectedTab.scopeAll');
}
const byWhom = (e: ExpectedItem) => {
  const when = formatWhen(e.createdAt, props.now);
  const who = whoMarked(e);
  return who
    ? t('alerts.quiet.expectedTab.by', { who, when })
    : t('alerts.quiet.expectedTab.byUnknown', { when });
};

async function remove(e: ExpectedItem) {
  removing.value = e.id;
  try {
    await api(`/egress/expected/${e.id}`, { method: 'DELETE' });
    toast.show(t('alerts.quiet.expectedTab.removed'));
    await list.load();
  } catch {
    toast.show(t('alerts.quiet.expectedTab.failed'), 'warning');
  } finally {
    removing.value = null;
  }
}
</script>

<template>
  <ErrorState
    v-if="list.error.value && !list.data.value"
    :message="$t('alerts.quiet.expectedTab.error')"
    :retrying="list.loading.value"
    @retry="list.load"
  />
  <EmptyState
    v-else-if="list.loaded.value && items.length === 0"
    :icon="BadgeCheck"
    :title="$t('alerts.tabs.expected')"
    :description="$t('alerts.quiet.expectedTab.empty')"
  />
  <ul
    v-else-if="items.length"
    class="flex flex-col divide-y divide-border rounded-card border border-border bg-surface-1"
    data-testid="expected-list"
  >
    <li
      v-for="e in items"
      :key="e.id"
      class="flex flex-wrap items-start gap-4 px-4 py-3"
      data-testid="expected-row"
    >
      <BadgeCheck class="mt-0.5 size-4 shrink-0 text-link" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="text-13 text-text">
          <code class="font-mono">{{ e.pattern }}</code>
          ·
          {{
            e.port === null
              ? $t('alerts.quiet.expectedTab.anyPort')
              : $t('alerts.quiet.expectedTab.port', { port: e.port })
          }}
          · {{ forWhat(e) }} · {{ e.cluster.name }}
          <template v-if="e.kind === 'shut'"> · {{ $t('alerts.quiet.expectedTab.shut') }}</template>
        </p>
        <p class="mt-1 text-12 text-text-muted" data-testid="expected-by">
          {{ byWhom(e) }}
          <template v-if="e.comment">
            · {{ $t('alerts.quiet.expectedTab.why', { why: e.comment }) }}</template
          >
        </p>
      </div>
      <BaseButton
        v-if="canManage"
        variant="ghost"
        :loading="removing === e.id"
        data-testid="expected-remove"
        @click="remove(e)"
      >
        {{ $t('alerts.quiet.expectedTab.remove') }}
      </BaseButton>
    </li>
  </ul>
</template>
