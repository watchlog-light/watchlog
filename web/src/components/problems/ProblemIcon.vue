<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Globe, HardDrive, Layers, Router } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';
import { CHAIN_ICON } from '@/components/causes/causeIcons';
import { SERVICE_LOGO_URL, ServiceLogo } from '@/components/ui/serviceLogos';
import type { ProblemKind, Tile } from '@/lib/problem-words';
import { NAV_ITEMS } from '@/router';

// What a problem is about (ADR-334): an application's logo, else the sidebar's own icon for that
// kind of thing, so the two never differ. The kind's name is what a screen reader says and the
// tooltip. A cause inside the thing itself (its memory limit, a new version) has the cause's icon.
const props = defineProps<{ icon: Tile['icon'] }>();
const { t } = useI18n();

const nav = (name: string) => NAV_ITEMS.find((n) => n.name === name)!.icon;
const KIND_ICON: Record<ProblemKind, Component> = {
  application: nav('applications'),
  workload: nav('workloads'),
  container: nav('workloads'),
  service: nav('workloads'),
  process: nav('workloads'),
  server: nav('servers'),
  node: nav('nodes'),
  volume: HardDrive,
  job: nav('scheduled-jobs'),
  certificate: nav('certificates'),
  // Uptime and Egress share the sidebar's globe.
  monitor: Globe,
  destination: nav('egress'),
  device: Router,
  cluster: Layers,
};
const kind = computed(() => ('kind' in props.icon ? props.icon.kind : null));
const logo = computed(() =>
  'kind' in props.icon && props.icon.kind === 'application' && props.icon.type
    ? props.icon.type in SERVICE_LOGO_URL
      ? props.icon.type
      : null
    : null,
);
const component = computed(() =>
  'cause' in props.icon ? CHAIN_ICON[props.icon.cause] : KIND_ICON[props.icon.kind],
);
const label = computed(() => (kind.value ? t(`problems.kind.${kind.value}`) : null));
</script>

<template>
  <span
    class="flex shrink-0 items-center justify-center"
    :role="label ? 'img' : undefined"
    :aria-label="label ?? undefined"
    :aria-hidden="label ? undefined : 'true'"
    :title="label ?? undefined"
    :data-kind="kind ?? undefined"
    data-testid="problem-icon"
  >
    <ServiceLogo v-if="logo" :type="logo" class="size-[23px]" />
    <component :is="component" v-else class="size-5" :stroke-width="1.9" aria-hidden="true" />
  </span>
</template>
