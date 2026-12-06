<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import ModalDialog from '@/components/ui/ModalDialog.vue';
import { memberKind, memberName, type QuietAlert } from '@/lib/quiet-alerts';
import { useToastStore } from '@/stores/toast';

// Quiet alerts: mark an egress alert as expected. Servers: these sources, everything on the
// server, the whole fleet; Kubernetes: these workloads, the namespace, the whole cluster.
// It posts the expectation with the alert's id, and the open alert resolves with no message.
const props = defineProps<{ alert: QuietAlert }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const toast = useToastStore();

type Scope = 'these' | 'node' | 'all';
const scope = ref<Scope>('these');
const why = ref('');
const busy = ref(false);
watch(open, (o) => {
  if (o) {
    scope.value = 'these';
    why.value = '';
  }
});

const kube = computed(() => props.alert.cluster.kind === 'kubernetes');
const l = computed(() => props.alert.labels);
const members = computed(() =>
  props.alert.members?.length ? props.alert.members : [{ labels: props.alert.labels }],
);
const count = computed(() => props.alert.memberCount ?? members.value.length);
const names = computed(() => members.value.map((m) => memberName(m.labels)).filter(Boolean));
const node = computed(() => l.value.node ?? members.value[0]?.labels.node ?? '');
const namespace = computed(() => l.value.namespace ?? members.value[0]?.labels.namespace ?? '');

const theseLabel = computed(() => {
  if (kube.value) return t('alerts.quiet.dialog.kube.these');
  if (count.value === 1) return t('alerts.quiet.dialog.server.theseOne', { name: names.value[0] });
  const kind = memberKind(members.value);
  const key =
    kind === 'services'
      ? 'theseServices'
      : kind === 'containers'
        ? 'theseContainers'
        : kind === 'groups'
          ? 'these'
          : 'theseSources';
  return t(`alerts.quiet.dialog.server.${key}`, { n: count.value });
});
const theseSub = computed(() => {
  if (kube.value) {
    return t('alerts.quiet.dialog.kube.theseSub', {
      names: names.value.slice(0, 3).join(', ') + (count.value > 3 ? '…' : ''),
      namespace: namespace.value,
    });
  }
  if (names.value.length < 2) return t('alerts.quiet.dialog.server.theseOneSub');
  return t('alerts.quiet.dialog.server.theseRange', {
    first: names.value[0],
    last: names.value[names.value.length - 1],
  });
});
const options = computed(() => {
  const side = kube.value ? 'kube' : 'server';
  return [
    { value: 'these' as const, label: theseLabel.value, sub: theseSub.value },
    {
      value: 'node' as const,
      label: t(`alerts.quiet.dialog.${side}.node`, { node: node.value }),
      sub: t(`alerts.quiet.dialog.${side}.nodeSub`, { namespace: namespace.value }),
    },
    {
      value: 'all' as const,
      label: t(`alerts.quiet.dialog.${side}.all`),
      sub: t(`alerts.quiet.dialog.${side}.allSub`, {
        fleet: props.alert.cluster.name,
        cluster: props.alert.cluster.name,
      }),
    },
  ];
});

/** A member's identity in the expectations' own words (the Egress page's source). */
function sourceOf(m: Record<string, string>): Record<string, string> {
  const s: Record<string, string> = {};
  if (m.namespace) s.namespace = m.namespace;
  if (m.node) s.host = m.node;
  if (m.workload) {
    s.workload = m.workload;
    if (m.workload_kind) s.workloadKind = m.workload_kind;
  } else if (m.group) {
    s.workload = m.group;
    s.workloadKind = 'ProcessGroup';
  } else if (m.unit) {
    s.workload = m.unit;
    s.workloadKind = 'Service';
  }
  if (m.compose_project) s.composeProject = m.compose_project;
  if (m.compose_service) s.composeService = m.compose_service;
  if (m.container) s.container = m.container;
  return s;
}

async function submit() {
  busy.value = true;
  try {
    const port = Number(l.value.port);
    await api('/egress/expected', {
      method: 'POST',
      body: {
        cluster: props.alert.cluster.id,
        pattern: l.value.destination,
        ...(Number.isInteger(port) && port > 0 ? { port } : {}),
        ...(scope.value === 'these'
          ? { sources: members.value.map((m) => sourceOf(m.labels)) }
          : scope.value === 'node'
            ? { scope: kube.value ? { namespace: namespace.value } : { node: node.value } }
            : {}),
        ...(why.value.trim() ? { comment: why.value.trim() } : {}),
        alertId: props.alert.id,
      },
    });
    toast.show(t('alerts.quiet.dialog.done'));
    open.value = false;
    emit('done');
  } catch {
    toast.show(t('alerts.quiet.dialog.failed'), 'warning');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ModalDialog v-model:open="open" :title="$t('alerts.quiet.dialog.title')">
    <div class="flex flex-col gap-4" data-testid="expected-dialog">
      <p class="text-13 text-text-muted" data-testid="expected-what">{{ alert.title }}.</p>
      <fieldset class="flex flex-col gap-2">
        <legend class="mb-2 text-13 text-text-muted">{{ $t('alerts.quiet.dialog.for') }}</legend>
        <label
          v-for="o in options"
          :key="o.value"
          :class="[
            'flex cursor-pointer items-start gap-3 rounded-card border px-4 py-3',
            scope === o.value ? 'border-border-strong bg-surface-2' : 'border-border',
          ]"
          :data-testid="`expected-scope-${o.value}`"
        >
          <input v-model="scope" type="radio" name="expected-scope" :value="o.value" class="mt-1" />
          <span class="flex flex-col">
            <span class="text-13 font-semibold text-text">{{ o.label }}</span>
            <span class="text-12 text-text-muted">{{ o.sub }}</span>
          </span>
        </label>
      </fieldset>
      <label class="flex flex-col gap-1.5">
        <span class="text-13 text-text"
          >{{ $t('alerts.quiet.dialog.why') }}
          <span class="text-text-muted">{{ $t('alerts.quiet.dialog.whyHint') }}</span></span
        >
        <input
          v-model="why"
          type="text"
          maxlength="500"
          class="h-10 rounded-control border border-border bg-bg px-3 text-14 text-text placeholder:text-text-subtle"
          :placeholder="$t('alerts.quiet.dialog.whyPlaceholder')"
          data-testid="expected-why"
        />
      </label>
      <p class="rounded-card border border-border px-4 py-3 text-12 text-text-muted">
        {{ $t('alerts.quiet.dialog.explain', { rule: alert.rule.name }) }}
      </p>
      <div class="flex justify-end gap-2">
        <BaseButton variant="secondary" @click="open = false">
          {{ $t('alerts.quiet.dialog.cancel') }}
        </BaseButton>
        <BaseButton :loading="busy" data-testid="expected-submit" @click="submit">
          {{ $t('alerts.quiet.dialog.submit') }}
        </BaseButton>
      </div>
    </div>
  </ModalDialog>
</template>
