<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Layers } from '@lucide/vue';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { countLine, needsAttention, toneOf } from '@/lib/all-clusters';
import { useAllClustersStore } from '@/stores/allClusters';
import ComboBox from '@/components/ui/ComboBox.vue';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { EverythingIcon } from './navIcons';

// The menu's scope (1.15.0): Everything, the organisation's clusters, fleets and monitors, or
// one cluster or Server fleet, each with its kind logo. Choosing one is the only way the
// selection changes (besides a link's ?cluster= or ?scope=all). Everything comes first, with a
// one-line summary for Pro ("3 need attention · 30 nodes and servers") and opens Vitals (Uptime
// for an organisation with no cluster); then Kubernetes and Server fleets as groups, each with
// its status dot when the summary is known, opening its Overview.
defineProps<{ collapsed: boolean }>();
const { t } = useI18n();
const tr = (k: string, v?: Record<string, unknown>) => t(k, v ?? {});
const router = useRouter();
const clusters = useClustersStore();
const all = useAllClustersStore();
const auth = useAuthStore();
const ALL = '__all__';
const DOT = {
  critical: 'bg-critical',
  warning: 'bg-warning',
  healthy: 'bg-ok',
  muted: 'bg-text-subtle',
};

const everything = computed(() => clusters.everything);
const current = computed(() => (everything.value ? null : clusters.selected));
const allNote = computed(() => {
  const s = all.summary;
  if (s) {
    const bad = s.clusters.filter(needsAttention).length;
    return t('allClusters.switcher.summary', {
      attention: bad
        ? t('allClusters.switcher.attention', { n: bad })
        : t('allClusters.switcher.healthy'),
      hosts: t('allClusters.hosts.both', { n: s.hosts.nodes + s.hosts.servers }),
    });
  }
  if (all.access === 'free') return t('allClusters.switcher.free');
  // A second line like every other row's: one line would be under 44 px on a tablet.
  return t('allClusters.switcher.everything');
});
const options = computed(() => {
  const rows = new Map((all.summary?.clusters ?? []).map((r) => [r.id, r]));
  return [
    {
      value: ALL,
      label: t('nav.everything'),
      description: allNote.value,
      icon: EverythingIcon,
    },
    ...clusters.list.map((c) => {
      const r = rows.get(c.id);
      return {
        value: c.id,
        label: c.name,
        description: r ? countLine(r, tr) : t(`clusters.kind.${c.kind}`),
        icon: KIND_LOGO[c.kind],
        group: t(
          c.kind === 'server' ? 'allClusters.filter.server' : 'allClusters.filter.kubernetes',
        ),
        ...(r ? { dot: DOT[toneOf(r.status)] } : {}),
      };
    }),
  ];
});
const icon = computed(() =>
  everything.value ? EverythingIcon : current.value ? KIND_LOGO[current.value.kind] : Layers,
);
const name = computed(() =>
  everything.value ? t('nav.everything') : (current.value?.name ?? t('clusterSwitcher.none')),
);
function choose(id: string | null) {
  if (id === ALL) {
    if (everything.value) return;
    clusters.selectEverything();
    void router.push(
      clusters.list.length === 0 && auth.uptime
        ? { name: 'uptime', query: { scope: 'all' } }
        : { name: 'all-clusters' },
    );
    return;
  }
  if (!id || (id === current.value?.id && !everything.value)) return;
  if (!clusters.select(id)) return;
  void router.push({ name: 'overview', query: { cluster: id } });
}

onMounted(() => {
  if (!auth.user) return;
  if (auth.isCloud || auth.demoMode) void all.ensure();
  if (clusters.loaded) return;
  clusters.load().catch(() => {});
});
</script>

<template>
  <div
    v-if="collapsed"
    data-testid="cluster-switcher-rail"
    class="flex h-10 items-center justify-center rounded-control border border-border bg-surface-2 text-text-muted"
    :title="name"
  >
    <component :is="icon" class="size-4" aria-hidden="true" />
    <span class="sr-only">{{ name }}</span>
  </div>
  <ComboBox
    v-else
    :model-value="everything ? ALL : (current?.id ?? null)"
    :options="options"
    :label="$t('clusterSwitcher.label')"
    :placeholder="$t('clusterSwitcher.none')"
    :icon="icon"
    :disabled="!clusters.loaded"
    testid="cluster-switcher"
    @update:model-value="choose"
  />
</template>
