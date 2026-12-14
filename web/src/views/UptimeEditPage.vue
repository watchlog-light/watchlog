<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowLeft, Check, Cloud, Globe, LoaderCircle, Server, Trash2, X } from '@lucide/vue';
import type { AlertChannelList, ServerList } from '@watchlog/api-types';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError } from '@/api/client';
import ServedByField from '@/components/uptime/ServedByField.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ComboBox from '@/components/ui/ComboBox.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import { useLoader } from '@/composables/useLoader';
import {
  canSave,
  DOWN_AFTER,
  hostOf,
  INTERVALS,
  KINDS,
  ms,
  servedByBody,
  type Monitor,
  type MonitorBody,
  type MonitorKind,
  type MonitorList,
  type ServedBy,
  type TrialResult,
} from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useToastStore } from '@/stores/toast';

// Adding or changing a monitor (ADR-290): what to check, from where, how often and when it is
// called down, what serves it, and where its alerts go. The address is tried as it is typed
// (POST /uptime/trials, nothing saved), so the person sees the check work before saving it.
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const clusters = useClustersStore();
const toast = useToastStore();
const editing = computed(() => (route.name === 'uptime-edit' ? String(route.params.id) : null));

const kind = ref<MonitorKind>('http');
const target = ref('');
const keyword = ref('');
const name = ref('');
const checker = ref<'cloud' | 'agent'>('cloud');
const clusterId = ref('');
const server = ref('');
const intervalS = ref<number>(300);
const downAfter = ref<number>(2);
const servedBy = ref<ServedBy | null>(null);
const channelIds = ref<string[]>([]);

const setup = useLoader(async () => {
  const [list, channels, existing] = await Promise.all([
    api<MonitorList>('/uptime/monitors'),
    api<AlertChannelList>('/alert-channels')
      .then((a) => a.channels)
      .catch(() => []),
    editing.value
      ? api<Monitor>(`/uptime/monitors/${editing.value}`).catch((err) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        })
      : Promise.resolve(null),
    clusters.ensure(),
  ]);
  return { list, channels, existing };
});
onMounted(async () => {
  await setup.load();
  const m = setup.data.value?.existing;
  if (m) {
    kind.value = m.kind;
    target.value = m.target;
    keyword.value = m.keyword ?? '';
    name.value = m.name;
    intervalS.value = m.intervalS;
    downAfter.value = m.downAfter;
    servedBy.value = m.servedBy;
    channelIds.value = [...m.channelIds];
    if (m.checker.kind === 'agent') {
      checker.value = 'agent';
      clusterId.value = m.checker.clusterId ?? '';
      server.value = m.checker.host;
    }
  } else {
    const limits = setup.data.value?.list.limits;
    intervalS.value = limits && limits.minIntervalS > 60 ? limits.minIntervalS : 60;
  }
});

const limits = computed(() => setup.data.value?.list.limits ?? null);
const used = computed(() => setup.data.value?.list.monitors.length ?? 0);
const channels = computed(() => setup.data.value?.channels ?? []);
const cluster = computed(() => clusters.list.find((c) => c.id === clusterId.value) ?? null);
const servers = ref<string[]>([]);
watch(
  () => cluster.value,
  async (c) => {
    servers.value = [];
    if (c?.kind !== 'server') return;
    try {
      const list = await api<ServerList>(`/clusters/${c.id}/servers`);
      servers.value = list.servers.map((s) => s.name).sort();
      if (!servers.value.includes(server.value)) server.value = servers.value[0] ?? '';
    } catch {
      servers.value = [];
    }
  },
);

const body = computed<MonitorBody>(() => ({
  ...(name.value.trim() ? { name: name.value.trim() } : {}),
  kind: kind.value,
  target: target.value.trim(),
  intervalS: intervalS.value,
  downAfter: downAfter.value,
  ...(kind.value === 'keyword' ? { keyword: keyword.value.trim() } : {}),
  checker:
    checker.value === 'cloud'
      ? { kind: 'cloud' }
      : {
          kind: 'agent',
          clusterId: clusterId.value,
          host: cluster.value?.kind === 'server' ? server.value : '',
        },
  channelIds: channelIds.value,
}));
const host = computed(() => hostOf(kind.value, target.value));

// The try: a while after the last keystroke, once; its answer is polled for at most 25 s.
const trial = ref<{
  state: 'idle' | 'trying' | 'done' | 'error';
  result?: TrialResult;
  error?: string;
}>({
  state: 'idle',
});
let trialTimer: ReturnType<typeof setTimeout> | undefined;
let trialSeq = 0;
onBeforeUnmount(() => {
  clearTimeout(trialTimer);
  trialSeq++;
});
watch(
  () =>
    JSON.stringify([body.value.kind, body.value.target, body.value.keyword, body.value.checker]),
  () => {
    clearTimeout(trialTimer);
    const seq = ++trialSeq;
    if (!auth.canManage || !canSave(body.value)) {
      trial.value = { state: 'idle' };
      return;
    }
    trialTimer = setTimeout(() => void runTrial(seq), 900);
  },
);
async function runTrial(seq: number) {
  trial.value = { state: 'trying' };
  try {
    // A try is the check alone: no name, channels or down-after.
    const b = body.value;
    const tried = { kind: b.kind, target: b.target, intervalS: b.intervalS, checker: b.checker };
    const { id } = await api<{ id: string }>('/uptime/trials', {
      method: 'POST',
      body: b.keyword !== undefined ? { ...tried, keyword: b.keyword } : tried,
    });
    for (let i = 0; i < 25 && seq === trialSeq; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (seq !== trialSeq) return;
      const r = await api<{ done: boolean; result: TrialResult | null }>(`/uptime/trials/${id}`);
      if (r.done && r.result) {
        trial.value = { state: 'done', result: r.result };
        return;
      }
    }
    if (seq === trialSeq) trial.value = { state: 'idle' };
  } catch (err) {
    if (seq !== trialSeq) return;
    // Too many tries in a minute: the next keystroke tries again.
    if (err instanceof ApiError && err.status === 429) trial.value = { state: 'idle' };
    else trial.value = { state: 'error', error: problemText(err) };
  }
}
const timings = computed(() => {
  const r = trial.value.result;
  if (!r?.ok) return [];
  return [
    { k: 'dns', v: r.dns_ms },
    { k: 'connect', v: r.connect_ms },
    { k: 'tls', v: r.tls_ms },
    { k: 'firstByte', v: r.first_byte_ms },
  ].filter((x) => x.v != null);
});
const certDays = computed(() => {
  const n = trial.value.result?.cert?.notAfter;
  return n ? Math.floor((n - Date.now()) / 86_400_000) : null;
});

function problemText(err: unknown): string {
  if (err instanceof ApiError) return err.problem?.detail ?? err.problem?.title ?? err.message;
  return String(err);
}

const saving = ref(false);
const saveError = ref('');
async function save() {
  if (!canSave(body.value)) return;
  saving.value = true;
  saveError.value = '';
  const payload: MonitorBody = {
    ...body.value,
    servedBy: servedBy.value ? servedByBody(servedBy.value) : null,
  };
  if (!editing.value && !servedBy.value) delete payload.servedBy;
  try {
    const m = editing.value
      ? await api<Monitor>(`/uptime/monitors/${editing.value}`, { method: 'PATCH', body: payload })
      : await api<Monitor>('/uptime/monitors', { method: 'POST', body: payload });
    toast.show(t('uptime.form.saved'));
    await router.push({ name: 'uptime-monitor', params: { id: m.id } });
  } catch (err) {
    saveError.value = problemText(err);
  } finally {
    saving.value = false;
  }
}

const deleting = ref(false);
async function remove() {
  await api(`/uptime/monitors/${editing.value}`, { method: 'DELETE' });
  await router.push({ name: 'uptime' });
}

const choice = (on: boolean) => [
  'inline-flex min-h-10 items-center justify-center rounded-control border px-3.5 text-14 transition-colors max-lg:min-h-11 max-lg:min-w-11',
  on
    ? 'border-text bg-text font-semibold text-bg'
    : 'border-border-strong text-text hover:bg-surface-2',
];
const toggleChannel = (id: string) => {
  channelIds.value = channelIds.value.includes(id)
    ? channelIds.value.filter((x) => x !== id)
    : [...channelIds.value, id];
};
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="uptime-edit">
    <RouterLink
      :to="editing ? { name: 'uptime-monitor', params: { id: editing } } : { name: 'uptime' }"
      class="inline-flex min-h-11 w-fit items-center gap-1.5 text-14 text-text-muted hover:text-text"
    >
      <ArrowLeft class="size-4" aria-hidden="true" />{{ $t('uptime.detail.back') }}
    </RouterLink>

    <ErrorState
      v-if="setup.error.value"
      :inline="setup.loaded.value"
      :message="$t('uptime.error')"
      :retrying="setup.loading.value"
      @retry="setup.load"
    />
    <SkeletonDetailHeader v-if="setup.skeleton.value" :label="$t('common.loading')" />
    <EmptyState
      v-else-if="setup.loaded.value && editing && !setup.data.value?.existing"
      :icon="Globe"
      :title="$t('uptime.detail.notFound')"
      description=""
    />

    <template v-else-if="setup.loaded.value">
      <h1 class="text-24 font-semibold tracking-tight text-text">
        {{
          editing
            ? $t('uptime.form.editTitle', { name: setup.data.value?.existing?.name ?? '' })
            : $t('uptime.form.addTitle')
        }}
      </h1>

      <div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <form
          class="flex min-w-0 flex-col gap-6 rounded-card border border-border bg-surface-1 p-5 sm:p-6"
          novalidate
          @submit.prevent="save"
        >
          <fieldset class="flex flex-col gap-2.5">
            <legend class="mb-2.5 text-14 font-semibold text-text">
              {{ $t('uptime.form.what') }}
            </legend>
            <div class="flex flex-wrap gap-2" role="radiogroup">
              <button
                v-for="k in KINDS"
                :key="k"
                type="button"
                role="radio"
                :aria-checked="kind === k"
                :class="choice(kind === k)"
                :data-testid="`uptime-kind-${k}`"
                @click="kind = k"
              >
                {{ $t(`uptime.form.kinds.${k}`) }}
              </button>
            </div>
          </fieldset>

          <label class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text">{{ $t('uptime.form.address') }}</span>
            <input
              v-model="target"
              type="text"
              inputmode="url"
              autocomplete="off"
              spellcheck="false"
              :placeholder="$t(`uptime.form.placeholder.${kind}`)"
              class="h-11 w-full rounded-control border border-border-strong bg-surface-1 px-3 font-mono text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none"
              data-testid="uptime-target"
            />
            <span class="text-13 text-text-muted">{{ $t(`uptime.form.addressHint.${kind}`) }}</span>
          </label>

          <label v-if="kind === 'keyword'" class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text">{{ $t('uptime.form.keyword') }}</span>
            <input
              v-model="keyword"
              type="text"
              maxlength="100"
              class="h-11 w-full rounded-control border border-border-strong bg-surface-1 px-3 text-14 text-text focus:border-primary focus:outline-none"
              data-testid="uptime-keyword"
            />
          </label>

          <fieldset class="flex flex-col gap-2.5">
            <legend class="mb-2.5 text-14 font-semibold text-text">
              {{ $t('uptime.form.from') }}
            </legend>
            <div class="grid gap-3 sm:grid-cols-2" role="radiogroup">
              <button
                v-for="c in ['cloud', 'agent'] as const"
                :key="c"
                type="button"
                role="radio"
                :aria-checked="checker === c"
                :class="[
                  'flex min-h-20 items-start gap-3 rounded-card border p-4 text-left transition-colors',
                  checker === c ? 'border-text bg-surface-2' : 'border-border hover:bg-surface-2',
                ]"
                :data-testid="`uptime-checker-${c}`"
                @click="checker = c"
              >
                <component
                  :is="c === 'cloud' ? Cloud : Server"
                  class="mt-0.5 size-5 shrink-0 text-text-muted"
                  aria-hidden="true"
                />
                <span class="flex flex-col gap-0.5">
                  <span class="text-14 font-semibold text-text">{{ $t(`uptime.form.${c}`) }}</span>
                  <span class="text-13 text-text-muted">{{ $t(`uptime.form.${c}Hint`) }}</span>
                </span>
              </button>
            </div>
            <div v-if="checker === 'agent'" class="grid gap-3 sm:grid-cols-2">
              <p v-if="!clusters.list.length" class="text-13 text-text-muted sm:col-span-2">
                {{ $t('uptime.form.agentNone') }}
              </p>
              <div v-else class="flex flex-col gap-1.5">
                <span class="text-13 text-text-muted" aria-hidden="true">{{
                  $t('uptime.form.cluster')
                }}</span>
                <ComboBox
                  :model-value="clusterId || null"
                  :options="clusters.list.map((c) => ({ value: c.id, label: c.name }))"
                  :label="$t('uptime.form.cluster')"
                  testid="uptime-cluster"
                  @update:model-value="(v) => (clusterId = v ?? '')"
                />
              </div>
              <div v-if="cluster?.kind === 'server'" class="flex flex-col gap-1.5">
                <span class="text-13 text-text-muted" aria-hidden="true">{{
                  $t('uptime.form.server')
                }}</span>
                <ComboBox
                  :model-value="server || null"
                  :options="servers.map((s) => ({ value: s, label: s }))"
                  :label="$t('uptime.form.server')"
                  :placeholder="$t('uptime.form.pickServer')"
                  testid="uptime-server"
                  @update:model-value="(v) => (server = v ?? '')"
                />
              </div>
            </div>
          </fieldset>

          <div class="flex flex-wrap gap-x-8 gap-y-5">
            <fieldset class="flex flex-col">
              <legend class="mb-2.5 text-14 font-semibold text-text">
                {{ $t('uptime.form.howOften') }}
              </legend>
              <div class="flex flex-wrap gap-2" role="radiogroup">
                <button
                  v-for="s in INTERVALS"
                  :key="s"
                  type="button"
                  role="radio"
                  :aria-checked="intervalS === s"
                  :disabled="!!limits && s < limits.minIntervalS"
                  :class="[
                    choice(intervalS === s),
                    'disabled:cursor-not-allowed disabled:opacity-50',
                  ]"
                  @click="intervalS = s"
                >
                  {{ $t('uptime.form.interval', { n: s / 60 }) }}
                </button>
              </div>
            </fieldset>
            <fieldset class="flex flex-col">
              <legend class="mb-2.5 text-14 font-semibold text-text">
                {{ $t('uptime.form.downAfter') }}
              </legend>
              <div class="flex flex-wrap gap-2" role="radiogroup">
                <button
                  v-for="n in DOWN_AFTER"
                  :key="n"
                  type="button"
                  role="radio"
                  :aria-checked="downAfter === n"
                  :class="choice(downAfter === n)"
                  @click="downAfter = n"
                >
                  {{ downAfter === n ? $t('uptime.form.failed', { n }) : n }}
                </button>
              </div>
            </fieldset>
          </div>

          <div class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text"
              >{{ $t('uptime.form.servedBy') }}
              <span class="font-normal text-text-muted">{{
                $t('uptime.form.optional')
              }}</span></span
            >
            <ServedByField v-model="servedBy" :host="host" :auto-pick="!editing" />
            <span class="text-13 text-text-muted">{{ $t('uptime.form.servedByHint') }}</span>
          </div>

          <fieldset class="flex flex-col">
            <legend class="mb-1 text-14 font-semibold text-text">
              {{ $t('uptime.form.alertsTo') }}
            </legend>
            <p class="mb-2.5 text-13 text-text-muted">{{ $t('uptime.form.alertsHint') }}</p>
            <div v-if="channels.length" class="flex flex-wrap gap-2">
              <button
                v-for="c in channels"
                :key="c.id"
                type="button"
                role="checkbox"
                :aria-checked="channelIds.includes(c.id)"
                :class="choice(channelIds.includes(c.id))"
                @click="toggleChannel(c.id)"
              >
                {{ c.name }}
              </button>
            </div>
            <p v-else class="text-13 text-text-muted">{{ $t('uptime.form.noChannels') }}</p>
          </fieldset>

          <label class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text">{{ $t('uptime.form.name') }}</span>
            <input
              v-model="name"
              type="text"
              maxlength="80"
              :placeholder="host"
              class="h-11 w-full rounded-control border border-border-strong bg-surface-1 px-3 text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none"
              data-testid="uptime-name"
            />
            <span class="text-13 text-text-muted">{{ $t('uptime.form.nameHint') }}</span>
          </label>

          <p
            v-if="saveError"
            role="alert"
            class="rounded-control border border-critical/40 bg-critical/10 px-3 py-2 text-14 text-text"
            data-testid="uptime-save-error"
          >
            {{ saveError }}
          </p>

          <div class="flex flex-wrap items-center gap-3 border-t border-border pt-5">
            <BaseButton
              type="submit"
              :loading="saving"
              :disabled="!auth.canManage || !canSave(body)"
              data-testid="uptime-save"
            >
              <Check class="size-4" aria-hidden="true" />{{
                editing ? $t('uptime.form.saveEdit') : $t('uptime.form.save')
              }}
            </BaseButton>
            <BaseButton variant="ghost" @click="router.back()">{{
              $t('uptime.form.cancel')
            }}</BaseButton>
            <BaseButton
              v-if="editing && auth.canManage"
              variant="ghost"
              data-testid="uptime-delete"
              @click="deleting = true"
            >
              <Trash2 class="size-4" aria-hidden="true" />{{ $t('uptime.detail.delete') }}
            </BaseButton>
            <span v-if="limits && !editing" class="ml-auto text-13 text-text-muted">
              {{ $t('uptime.form.plan', { used, max: limits.monitors }) }}
              <template v-if="limits.minIntervalS > 60">
                · {{ $t('uptime.form.proInterval') }}</template
              >
            </span>
          </div>
        </form>

        <aside
          class="flex h-fit flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
          aria-live="polite"
          data-testid="uptime-trial"
        >
          <template v-if="trial.state === 'done' && trial.result">
            <p class="flex items-center gap-2 text-14 font-semibold text-text">
              <component
                :is="trial.result.ok ? Check : X"
                :class="['size-4', trial.result.ok ? 'text-ok-text' : 'text-critical-text']"
                aria-hidden="true"
              />{{
                trial.result.ok
                  ? $t('uptime.form.trial.title')
                  : $t('uptime.form.trial.failedTitle')
              }}
            </p>
            <p class="flex items-baseline gap-3">
              <span class="font-mono text-24 font-semibold text-text">{{
                trial.result.ok ? (trial.result.status ?? '✓') : (trial.result.error_kind ?? '—')
              }}</span>
              <span
                v-if="trial.result.total_ms != null"
                class="font-mono text-13 text-text-muted"
                >{{ $t('uptime.form.trial.in', { ms: ms(trial.result.total_ms) }) }}</span
              >
            </p>
            <p
              v-if="!trial.result.ok && trial.result.error"
              class="font-mono text-13 break-all text-text-muted"
            >
              {{ trial.result.error }}
            </p>
            <dl class="grid grid-cols-[minmax(0,1fr)_auto] text-14">
              <template v-for="x in timings" :key="x.k">
                <dt class="border-t border-border py-2 text-text-muted">
                  {{ $t(`uptime.form.trial.${x.k}`) }}
                </dt>
                <dd class="border-t border-border py-2 text-right font-mono text-13 text-text">
                  {{ ms(x.v) }}
                </dd>
              </template>
              <template v-if="certDays !== null">
                <dt class="border-t border-border py-2 text-text-muted">
                  {{ $t('uptime.form.trial.certificate') }}
                </dt>
                <dd
                  :class="[
                    'border-t border-border py-2 text-right font-mono text-13',
                    certDays < 14 ? 'text-warning-text' : 'text-text',
                  ]"
                >
                  {{
                    certDays < 0
                      ? $t('uptime.detail.check.expired')
                      : $t('uptime.detail.check.valid', { n: certDays }, certDays)
                  }}
                </dd>
              </template>
              <template v-if="kind === 'keyword' && trial.result.keyword_found !== undefined">
                <dt class="border-t border-border py-2 text-text-muted">
                  {{ $t('uptime.form.keyword') }}
                </dt>
                <dd
                  :class="[
                    'border-t border-border py-2 text-right text-13',
                    trial.result.keyword_found ? 'text-ok-text' : 'text-critical-text',
                  ]"
                >
                  {{
                    trial.result.keyword_found
                      ? $t('uptime.form.trial.keywordFound')
                      : $t('uptime.form.trial.keywordMissing')
                  }}
                </dd>
              </template>
            </dl>
          </template>
          <p
            v-else-if="trial.state === 'trying'"
            class="flex items-center gap-2 text-14 text-text-muted"
          >
            <LoaderCircle class="size-4 animate-spin" aria-hidden="true" />{{
              $t('uptime.form.trial.trying')
            }}
          </p>
          <p
            v-else-if="trial.state === 'error'"
            class="text-14 text-critical-text"
            data-testid="uptime-trial-error"
          >
            {{ $t('uptime.form.trial.error', { error: trial.error }) }}
          </p>
          <p v-else class="text-14 text-text-muted">{{ $t('uptime.form.trial.idle') }}</p>
          <p class="text-12 text-text-muted">{{ $t('uptime.form.trial.hint') }}</p>
        </aside>
      </div>

      <ConfirmDialog
        v-if="editing"
        v-model:open="deleting"
        :title="$t('uptime.detail.deleteTitle', { name: setup.data.value?.existing?.name ?? '' })"
        :lines="[$t('uptime.detail.deleteBody')]"
        :confirm-label="$t('uptime.detail.delete')"
        :action="remove"
        testid="uptime-delete-dialog"
      />
    </template>
  </div>
</template>
