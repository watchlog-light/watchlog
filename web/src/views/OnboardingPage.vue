<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  Globe,
  LoaderCircle,
  Mail,
  X,
} from '@lucide/vue';
import type {
  AlertChannelList,
  CreateClusterResponse,
  CreatedAlertChannel,
  IssueTokenResponse,
} from '@watchlog/api-types';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError, hasProblemType, ProblemType } from '@/api/client';
import { funnel } from '@/api/cloud';
import { useProOffer } from '@/composables/useProOffer';
import AddChannelForm from '@/components/channels/AddChannelForm.vue';
import ResendVerification from '@/components/cloud/ResendVerification.vue';
import VerifyCode from '@/components/cloud/VerifyCode.vue';
import FirstMonitorWatched from '@/components/onboarding/FirstMonitorWatched.vue';
import TelegramCard from '@/components/channels/TelegramCard.vue';
import TypeCard from '@/components/channels/TypeCard.vue';
import LiveChecklist from '@/components/onboarding/LiveChecklist.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import CodeBlock from '@/components/ui/CodeBlock.vue';
import TextField from '@/components/ui/TextField.vue';
import { KIND_LOGO } from '@/components/ui/kindLogos';
import { useCopy } from '@/composables/useCopy';
import { useOnboardingStatus } from '@/composables/useOnboardingStatus';
import { problemText, useUptimeTrial } from '@/composables/useUptimeTrial';
import { ms, type Monitor, type MonitorBody } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useUptimeStore } from '@/stores/uptime';

// The Cloud wizard (ADR-176, SPEC §10.2; Choose.dc.html and Install.dc.html): Kubernetes
// or Docker and a name; then one command with the token in it, the live checklist ticking
// from the event stream, "Open dashboard" turning primary (and pulsing) with the first
// metrics, an optional alert channel, and troubleshooting after 2 minutes without an
// agent. The cluster's id is in the URL (?id=); the token is shown once, so a reload
// offers a new command instead.
// Where Uptime runs (ADR-290, designs 8 and 9), "A website or API" comes first and is chosen:
// an address, tried as it is typed, and "Start checking" makes the first monitor with the
// plan's defaults (HTTPS, the plan's shortest interval, from WatchLog Cloud, email alerts to the
// account's address). An unverified address asks for the emailed code in place, keeping what
// was typed. Then the "is being watched" page (?monitor=). `?kind=kubernetes|server` opens with
// that choice (the agent's way in from Uptime and the sidebar).
type Kind = 'kubernetes' | 'server';
type Choice = 'website' | Kind;
type Method = 'helm' | 'kubectl' | 'script' | 'deb' | 'rpm' | 'dockerRun' | 'compose';
const TROUBLE_AFTER_MS = 2 * 60 * 1000;

const { t } = useI18n();
// Cloud: how a plan-limit refusal offers Pro (the price from GET /plan).
const offer = useProOffer();
const auth = useAuthStore();
const clusters = useClustersStore();
const route = useRoute();
const router = useRouter();

const asked: Kind | null =
  route.query.kind === 'kubernetes' || route.query.kind === 'server' ? route.query.kind : null;
const choices = computed<Choice[]>(() =>
  auth.uptime ? ['website', 'kubernetes', 'server'] : ['kubernetes', 'server'],
);
const choice = ref<Choice>(asked ?? (auth.uptime ? 'website' : 'kubernetes'));
const kind = ref<Kind>(asked ?? 'kubernetes');
watch(choice, (c) => {
  if (c !== 'website') kind.value = c;
});
const slug = computed(() =>
  (auth.user?.org.slug ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40),
);
const suggested = (k: Kind) =>
  slug.value ? `${slug.value}-${k === 'server' ? 'servers' : 'prod'}` : 'my-cluster';
const name = ref(suggested('kubernetes'));
const nameEdited = ref(false);
watch(kind, (k) => {
  if (!nameEdited.value) name.value = suggested(k);
});
const createError = ref<string>();
const creating = ref(false);

/** The cluster being installed, and its one-time commands (lost on reload). */
const clusterId = computed(() => (typeof route.query.id === 'string' ? route.query.id : null));
const created = ref<{
  id: string;
  name: string;
  kind: Kind;
  install: CreateClusterResponse['install'];
} | null>(null);
/** The first monitor, once made (?monitor=): the "is being watched" page. */
const monitorId = computed(() =>
  auth.uptime && typeof route.query.monitor === 'string' ? route.query.monitor : null,
);
const step = computed<'choose' | 'install' | 'watched'>(() =>
  clusterId.value ? 'install' : monitorId.value ? 'watched' : 'choose',
);
/** The empty cluster being changed after "back" from the install step. */
const changing = ref<{ id: string; name: string; kind: Kind } | null>(null);
const startedAt = ref(Date.now());

const known = computed(() => clusters.list.find((c) => c.id === clusterId.value) ?? null);
const current = computed(() =>
  created.value && created.value.id === clusterId.value
    ? created.value
    : known.value
      ? { id: known.value.id, name: known.value.name, kind: known.value.kind, install: null }
      : null,
);
const currentKind = computed<Kind>(() => current.value?.kind ?? kind.value);

async function create() {
  createError.value = undefined;
  const value = name.value.trim();
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) {
    createError.value = t('clusters.errors.invalidName');
    return;
  }
  if (changing.value && !(await applyChange(changing.value, value))) return;
  if (step.value === 'install') return;
  creating.value = true;
  try {
    const res = await api<CreateClusterResponse>('/clusters', {
      method: 'POST',
      body: { name: value, kind: kind.value },
    });
    created.value = {
      id: res.cluster.id,
      name: res.cluster.name,
      kind: res.cluster.kind,
      install: res.install,
    };
    startedAt.value = Date.now();
    await router.replace({ name: 'onboarding', query: { id: res.cluster.id } });
    await clusters.load().catch(() => undefined);
    clusters.select(res.cluster.id);
  } catch (err) {
    createError.value = hasProblemType(err, ProblemType.nameTaken)
      ? t('clusters.errors.nameTaken')
      : ((await offer.limitMessageFresh(err)) ??
        (err instanceof ApiError && err.status === 400
          ? t('clusters.errors.invalidName')
          : t('clusters.errors.generic')));
  } finally {
    creating.value = false;
  }
}

/** After a reload the token is gone: a new token gives a new command (the old one stays). */
const reissuing = ref(false);
const reissueError = ref(false);
async function reissue() {
  if (!current.value) return;
  reissuing.value = true;
  reissueError.value = false;
  try {
    const res = await api<IssueTokenResponse>(
      `/clusters/${encodeURIComponent(current.value.id)}/tokens`,
      { method: 'POST' },
    );
    created.value = { ...current.value, install: res.install };
  } catch {
    reissueError.value = true;
  } finally {
    reissuing.value = false;
  }
}

// ------------------------------------------------------------------ the commands
const METHODS: Record<Kind, Method[]> = {
  kubernetes: ['helm', 'kubectl'],
  // Servers (ADR-209): the one command first; Docker when nothing goes on the host.
  server: ['script', 'deb', 'rpm', 'dockerRun', 'compose'],
};
const methods = computed(() =>
  METHODS[currentKind.value].filter((m) => !!current.value?.install?.[m]),
);
const method = ref<Method>('helm');
watch(
  methods,
  (list) => {
    if (!list.includes(method.value) && list[0]) method.value = list[0];
  },
  { immediate: true },
);
const command = computed(() => current.value?.install?.[method.value] ?? '');
const { state: copyState, copy } = useCopy();
async function copyCommand() {
  await copy(command.value);
  funnel('install_command_copied', { method: method.value.toLowerCase(), kind: currentKind.value });
}
const tabs = ref<HTMLElement[]>([]);
function onTabKey(e: KeyboardEvent, i: number) {
  const n = methods.value.length;
  const next =
    e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : null;
  if (next === null) return;
  e.preventDefault();
  method.value = methods.value[next]!;
  tabs.value[next]?.focus();
}
/** Where the agents push to, for the troubleshooting's "allow this host and port". */
const ingestHost = computed(() => {
  const m = /https?:\/\/[^\s'"\\]+/.exec(current.value?.install?.[methods.value[0]!] ?? '');
  if (!m || !URL.canParse(m[0])) return '';
  const u = new URL(m[0]);
  return `${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
});
const podSecurityFix =
  'kubectl label namespace watchlog pod-security.kubernetes.io/enforce=privileged --overwrite';

// ------------------------------------------------------------------ the live checklist
const { status } = useOnboardingStatus(
  computed(() => (step.value === 'install' ? clusterId.value : null)),
);
const ready = computed(() => !!status.value?.ready);
const heard = computed(() => status.value?.steps.find((s) => s.id === 'agent')?.state === 'done');
const now = ref(Date.now());
const clock = setInterval(() => (now.value = Date.now()), 5000);
onBeforeUnmount(() => clearInterval(clock));
/** Troubleshooting: after 2 minutes on this page without a heartbeat (SPEC §10.3). */
const troubled = computed(
  () => step.value === 'install' && !heard.value && now.value - startedAt.value >= TROUBLE_AFTER_MS,
);
watch(troubled, (on) => {
  if (on) funnel('onboarding_troubleshooting_shown', { kind: currentKind.value });
});

// ------------------------------------------------------------------ back to step 1
// Until an agent has connected, the install step can go back to change the type or the
// name (the browser's back button too). The cluster is still empty, so Continue then
// renames it (the command stays valid: it doesn't carry the name), replaces it when the
// type changed (a new command; Free holds one cluster, so the empty one goes first), or
// returns to the same command when nothing changed.
const lastInstall = ref<{ id: string; name: string; kind: Kind; heard: boolean } | null>(null);
watch(
  [current, heard],
  ([c, h]) => {
    if (step.value === 'install' && c)
      lastInstall.value = { id: c.id, name: c.name, kind: c.kind, heard: h };
  },
  { immediate: true },
);
const canGoBack = computed(() => step.value === 'install' && !!current.value && !heard.value);
async function back() {
  await router.push({ name: 'onboarding' });
}
watch(step, (s) => {
  const last = lastInstall.value;
  if (s !== 'choose' || !last || last.heard) {
    changing.value = null;
    return;
  }
  changing.value = { id: last.id, name: last.name, kind: last.kind };
  nameEdited.value = true;
  choice.value = last.kind;
  kind.value = last.kind;
  name.value = last.name;
  createError.value = undefined;
});

/** Applies a change to the empty cluster; false when it failed (the error is shown). */
async function applyChange(prev: { id: string; name: string; kind: Kind }, value: string) {
  creating.value = true;
  const path = `/clusters/${encodeURIComponent(prev.id)}`;
  try {
    if (prev.kind === kind.value) {
      if (prev.name !== value) {
        await api(path, { method: 'PATCH', body: { name: value } });
        if (created.value?.id === prev.id) created.value = { ...created.value, name: value };
        await clusters.load().catch(() => undefined);
      }
      changing.value = null;
      await router.push({ name: 'onboarding', query: { id: prev.id } });
      return true;
    }
    await api(path, { method: 'DELETE' });
    changing.value = null;
    lastInstall.value = null;
    if (created.value?.id === prev.id) created.value = null;
    await clusters.load().catch(() => undefined);
    return true;
  } catch (err) {
    createError.value = hasProblemType(err, ProblemType.nameTaken)
      ? t('clusters.errors.nameTaken')
      : err instanceof ApiError && err.status === 403
        ? t('onboarding.choose.change.ownerOnly', { name: prev.name })
        : err instanceof ApiError && err.status === 400
          ? t('clusters.errors.invalidName')
          : t('clusters.errors.generic');
    return false;
  } finally {
    creating.value = false;
  }
}
const helpHref = computed(() => {
  const subject = t('onboarding.trouble.helpSubject');
  const body = t('onboarding.trouble.helpBody', {
    id: current.value?.id ?? '',
    kind: t(`clusters.kind.${currentKind.value}`),
  });
  return `mailto:${auth.cloud?.supportEmail ?? ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
});

async function openDashboard() {
  funnel('onboarding_dashboard_opened', { kind: currentKind.value });
  if (current.value) clusters.select(current.value.id);
  await router.push({
    name: 'overview',
    query: current.value ? { cluster: current.value.id } : {},
  });
}
const sampleUrl = computed(() => auth.cloud?.sampleUrl ?? 'https://demo.watchlog.io');
const sampleOpened = () => funnel('sample_opened');

// ------------------------------------------------------------------ alerts (optional)
type Channel = 'slack' | 'telegram' | 'email';
const channel = ref<Channel | null>(null);
const channels = ref<AlertChannelList['channels']>([]);
async function loadChannels() {
  try {
    channels.value = (await api<AlertChannelList>('/alert-channels')).channels;
  } catch {
    channels.value = [];
  }
}
watch(ready, (r) => {
  if (r) void loadChannels();
});
const verifiedEmail = computed(() =>
  auth.account?.emailVerified ? auth.account.email : (auth.user?.email ?? ''),
);
const of = (type: string) => channels.value.filter((c) => c.type === type);
const firstChannel = computed(() => channels.value.length === 0);
async function channelAdded() {
  await loadChannels();
}

const steps = computed(() =>
  step.value === 'watched'
    ? [
        { id: 'what', state: 'done' },
        { id: 'install', state: 'done' },
        { id: 'alerts', state: 'current' },
      ]
    : [
        { id: 'what', state: step.value === 'choose' ? 'current' : 'done' },
        {
          id: 'install',
          state: step.value === 'install' ? (ready.value ? 'done' : 'current') : 'next',
        },
        { id: 'alerts', state: ready.value ? 'current' : 'next' },
      ],
);

// ------------------------------------------------------------------ a website or API
const uptime = useUptimeStore();
const address = ref('');
const target = computed(() => {
  const v = address.value.trim();
  return !v || /^https?:\/\//i.test(v) ? v : `https://${v}`;
});
/** The plan's shortest interval (5 min on Free), from the monitors' list. */
const intervalS = ref(300);
watch(
  [choice, () => auth.uptime],
  async ([c, on]) => {
    if (c !== 'website' || !on) return;
    try {
      const l = await uptime.ensure();
      intervalS.value = l.limits ? Math.max(60, l.limits.minIntervalS) : 60;
    } catch {
      // The defaults stand; "Start checking" says what the server refuses.
    }
  },
  { immediate: true },
);
const firstBody = computed<MonitorBody>(() => ({
  kind: 'http',
  target: target.value,
  intervalS: intervalS.value,
  downAfter: 2,
  checker: { kind: 'cloud' },
}));
const { trial, certDays } = useUptimeTrial(
  firstBody,
  () => auth.canManage && choice.value === 'website' && step.value === 'choose',
);
const needsCode = ref(false);
const starting = ref(false);
const startError = ref<string>();

/** The account's own email channel: one already to its address, else a new one. */
async function emailChannel(): Promise<string | null> {
  const email = auth.account?.email ?? auth.user?.email;
  if (!email) return null;
  try {
    const list = (await api<AlertChannelList>('/alert-channels')).channels;
    const mine = list.find(
      (c) =>
        c.type === 'email' &&
        c.config.recipients?.some((r) => r.toLowerCase() === email.toLowerCase()),
    );
    if (mine) return mine.id;
    const made = await api<CreatedAlertChannel>('/alert-channels', {
      method: 'POST',
      body: {
        type: 'email',
        name: t('channels.types.email'),
        settings: { recipients: [email] },
        useForAllRules: list.length === 0,
      },
    });
    return made.channel.id;
  } catch {
    // The monitor still starts; its page and Settings › Alerts add a channel.
    return null;
  }
}

async function startChecking() {
  startError.value = undefined;
  if (!target.value || !URL.canParse(target.value)) {
    startError.value = t('onboarding.website.invalid');
    return;
  }
  // The try needs no verified address; the monitor does (checks run from our servers).
  if (auth.isCloud && auth.account && !auth.account.emailVerified) {
    needsCode.value = true;
    return;
  }
  starting.value = true;
  try {
    const channelId = await emailChannel();
    const m = await api<Monitor>('/uptime/monitors', {
      method: 'POST',
      body: { ...firstBody.value, channelIds: channelId ? [channelId] : [] },
    });
    needsCode.value = false;
    uptime.reset();
    await router.replace({ name: 'onboarding', query: { monitor: m.id } });
  } catch (err) {
    if (hasProblemType(err, ProblemType.emailUnverified)) needsCode.value = true;
    else startError.value = (await offer.limitMessageFresh(err)) ?? problemText(err);
  } finally {
    starting.value = false;
  }
}
async function codeConfirmed() {
  needsCode.value = false;
  await startChecking();
}
function submit() {
  if (choice.value === 'website') void startChecking();
  else void create();
}
</script>

<template>
  <div class="flex min-h-screen flex-col bg-bg text-text">
    <header
      class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border px-4 py-4 md:px-8"
    >
      <span class="flex items-center gap-2.5 text-16 font-semibold tracking-tight">
        <img :src="logoUrl" alt="" class="size-8" />{{ $t('app.name') }}
      </span>
      <ol
        class="flex flex-wrap items-center gap-2 text-14 max-sm:order-last max-sm:w-full"
        :aria-label="$t('onboarding.steps.label')"
      >
        <template v-for="(s, i) in steps" :key="s.id">
          <li v-if="i > 0" aria-hidden="true" class="px-1 text-text-subtle">—</li>
          <li
            :class="[
              'flex items-center gap-2',
              s.state === 'current' ? 'font-semibold text-text' : 'text-text-muted',
            ]"
            :aria-current="s.state === 'current' ? 'step' : undefined"
          >
            <span
              :class="[
                'flex size-6 items-center justify-center rounded-full text-12',
                s.state === 'current'
                  ? 'bg-primary text-on-primary'
                  : s.state === 'done'
                    ? 'bg-primary-soft text-link'
                    : 'border border-border-strong',
              ]"
              aria-hidden="true"
            >
              <Check v-if="s.state === 'done'" class="size-3.5" />
              <template v-else>{{ i + 1 }}</template>
            </span>
            {{ $t(`onboarding.steps.${s.id}`) }}
            <span v-if="s.state === 'done'" class="sr-only">{{ $t('onboarding.steps.done') }}</span>
          </li>
        </template>
      </ol>
      <span class="max-w-60 truncate text-14 text-text-muted" data-testid="wizard-context">
        {{
          current
            ? `${current.name} · ${$t(`clusters.kind.${current.kind}`)}`
            : (auth.account?.email ?? auth.user?.email)
        }}
      </span>
    </header>

    <!-- 1. What do you want to monitor? -->
    <main
      v-if="step === 'choose'"
      :class="[
        'mx-auto flex w-full flex-1 flex-col gap-8 px-4 py-10 md:px-6 md:py-14',
        choices.length > 2 ? 'max-w-[1120px]' : 'max-w-[920px]',
      ]"
      data-testid="wizard-choose"
    >
      <div class="flex flex-col gap-2">
        <h1 class="text-24 font-semibold md:text-32">{{ $t('onboarding.choose.title') }}</h1>
        <p class="text-16 text-text-muted">{{ $t('onboarding.choose.intro') }}</p>
      </div>
      <fieldset>
        <legend class="sr-only">{{ $t('onboarding.choose.legend') }}</legend>
        <div
          :class="[
            'grid grid-cols-1 gap-4',
            choices.length > 2 ? 'md:grid-cols-2 lg:grid-cols-3' : 'md:grid-cols-2',
          ]"
        >
          <label
            v-for="k in choices"
            :key="k"
            :data-testid="`kind-${k}`"
            :class="[
              'flex min-h-44 cursor-pointer flex-col gap-3 rounded-card border-2 bg-surface-1 p-5 transition-colors md:p-6',
              'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary',
              choice === k
                ? 'border-primary ring-4 ring-primary-soft'
                : 'border-border hover:border-border-strong',
            ]"
          >
            <input v-model="choice" type="radio" name="kind" :value="k" class="sr-only" />
            <span class="flex w-full items-center justify-between gap-3">
              <span class="flex items-center gap-2.5 text-20 font-semibold">
                <Globe
                  v-if="k === 'website'"
                  class="size-6 shrink-0 text-ok-text"
                  aria-hidden="true"
                />
                <component :is="KIND_LOGO[k]" v-else class="size-6 shrink-0" aria-hidden="true" />
                {{ $t(`onboarding.choose.${k}.title`) }}
              </span>
              <span
                :class="[
                  'size-5 shrink-0 rounded-full',
                  choice === k ? 'border-[6px] border-primary' : 'border-2 border-border-strong',
                ]"
                aria-hidden="true"
              />
            </span>
            <span class="text-14 leading-relaxed text-text-muted">{{
              $t(`onboarding.choose.${k}.body`)
            }}</span>
            <span
              v-if="k === 'website'"
              class="self-start rounded-control bg-ok/15 px-2 py-0.5 text-12 font-semibold text-ok-text"
              >{{ $t('onboarding.choose.website.ready') }}</span
            >
            <span class="font-mono text-13 text-text-muted">{{
              $t(`onboarding.choose.${k}.how`)
            }}</span>
          </label>
        </div>
      </fieldset>
      <p
        v-if="changing"
        class="rounded-card border border-border bg-surface-1 p-4 text-14 leading-relaxed text-text-muted"
        data-testid="wizard-changing"
      >
        {{ $t('onboarding.choose.change.note', { name: changing.name }) }}
      </p>
      <form class="flex flex-col gap-8" novalidate @submit.prevent="submit">
        <template v-if="choice === 'website'">
          <div
            class="grid grid-cols-1 gap-6 rounded-card border border-border bg-surface-1 p-5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] md:p-6"
            data-testid="website-address"
          >
            <TextField
              v-model="address"
              :label="$t('onboarding.website.label')"
              :placeholder="$t('uptime.form.placeholder.http')"
              :hint="
                $t(
                  'onboarding.website.hint',
                  { n: Math.round(intervalS / 60) },
                  Math.round(intervalS / 60),
                )
              "
              :error="startError"
              autocomplete="url"
              :maxlength="2048"
              technical
              data-testid="website-input"
            />
            <div
              class="flex min-w-0 flex-col gap-2 text-14"
              aria-live="polite"
              data-testid="website-trial"
              :data-state="trial.state"
            >
              <p v-if="trial.state === 'idle'" class="text-text-muted md:pt-7">
                {{ $t('uptime.form.trial.idle') }}
              </p>
              <p
                v-else-if="trial.state === 'trying'"
                class="flex items-center gap-2 text-text-muted md:pt-7"
              >
                <LoaderCircle class="size-4 animate-spin" aria-hidden="true" />
                {{ $t('uptime.form.trial.trying') }}
              </p>
              <p v-else-if="trial.state === 'error'" class="text-critical-text md:pt-7">
                {{ $t('uptime.form.trial.error', { error: trial.error }) }}
              </p>
              <template v-else-if="trial.result?.ok">
                <p class="flex items-center gap-2 font-semibold text-text">
                  <Check class="size-4 text-ok-text" aria-hidden="true" />
                  {{ $t('uptime.form.trial.title') }}
                </p>
                <p class="flex items-baseline gap-2">
                  <b v-if="trial.result.status" class="font-mono text-24 text-text"
                    >{{ trial.result.status }}{{ ' ' }}</b
                  >
                  <span class="font-mono text-13 text-text-muted">{{
                    $t('uptime.form.trial.in', { ms: ms(trial.result.total_ms) })
                  }}</span>
                </p>
                <p
                  v-if="certDays !== null"
                  class="flex flex-wrap justify-between gap-x-4 border-t border-border pt-2"
                  data-testid="website-cert"
                >
                  <span class="text-text-muted">{{ $t('uptime.form.trial.certificate') }}</span>
                  <span class="font-mono text-13 text-text">{{
                    certDays >= 0
                      ? $t('onboarding.website.certValid', { n: certDays }, certDays)
                      : $t('onboarding.website.certExpired')
                  }}</span>
                </p>
              </template>
              <template v-else>
                <p class="flex items-center gap-2 font-semibold text-critical-text">
                  <X class="size-4" aria-hidden="true" />
                  {{ $t('uptime.form.trial.failedTitle') }}
                </p>
                <p class="text-13 wrap-anywhere text-text-muted">
                  {{ trial.result?.error ?? trial.result?.error_kind }}
                </p>
              </template>
            </div>
          </div>
          <section
            v-if="needsCode"
            class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5 md:p-6"
            data-testid="website-verify"
            aria-labelledby="verify-title"
          >
            <h2 id="verify-title" class="text-16 font-semibold">
              {{ $t('onboarding.website.verifyTitle') }}
            </h2>
            <p class="text-14 text-text-muted">
              {{ $t('onboarding.website.verifyBody', { email: auth.account?.email ?? '' }) }}
            </p>
            <VerifyCode compact @verified="codeConfirmed" />
            <ResendVerification compact class="items-start" />
          </section>
        </template>
        <div v-else class="max-w-[420px]">
          <TextField
            v-model="name"
            :label="$t(`onboarding.choose.name.${kind}`)"
            :hint="$t('onboarding.choose.nameHint')"
            :error="createError"
            required
            :maxlength="63"
            data-testid="cluster-name"
            @update:model-value="nameEdited = true"
          />
        </div>
        <div
          class="flex flex-wrap-reverse items-center justify-between gap-4 border-t border-border pt-6"
        >
          <a
            :href="sampleUrl"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-11 items-center gap-1.5 text-16 font-medium text-link hover:text-primary-hover"
            data-testid="sample-link"
            @click="sampleOpened"
          >
            {{ $t('onboarding.sample.first') }}
            <ExternalLink class="size-4" aria-hidden="true" />
            <span class="sr-only">{{ $t('onboarding.sample.newTab') }}</span>
          </a>
          <BaseButton
            v-if="choice === 'website'"
            type="submit"
            :loading="starting"
            class="max-sm:w-full"
            data-testid="website-start"
          >
            {{ $t('onboarding.website.start') }}
          </BaseButton>
          <BaseButton
            v-else
            type="submit"
            :loading="creating"
            class="max-sm:w-full"
            data-testid="wizard-continue"
          >
            {{ $t('onboarding.choose.continue') }}
          </BaseButton>
        </div>
      </form>
    </main>

    <!-- A website or API: the first monitor is being watched. -->
    <FirstMonitorWatched v-else-if="step === 'watched'" :monitor-id="monitorId!" />

    <!-- 2. Install, the live checklist, 3. alerts -->
    <main
      v-else
      class="mx-auto flex w-full max-w-[1200px] flex-1 flex-wrap items-start gap-8 px-4 pt-8 pb-14 md:px-6 md:pt-10"
      data-testid="wizard-install"
    >
      <section class="flex min-w-0 flex-[999_1_600px] flex-col gap-6">
        <div class="flex flex-col gap-2">
          <button
            v-if="canGoBack"
            type="button"
            class="-ml-1 inline-flex min-h-11 items-center gap-1.5 self-start px-1 text-14 font-medium text-link hover:text-primary-hover lg:min-h-9"
            data-testid="wizard-back"
            @click="back"
          >
            <ArrowLeft class="size-4" aria-hidden="true" />
            {{ $t('onboarding.install.back') }}
          </button>
          <h1 class="text-24 font-semibold md:text-32">{{ $t('onboarding.install.title') }}</h1>
          <p class="text-16 text-text-muted">
            {{ $t(`onboarding.install.intro.${currentKind}`, { name: current?.name ?? '' }) }}
          </p>
        </div>

        <div
          v-if="current?.install"
          class="overflow-hidden rounded-card border border-border bg-surface-1"
          data-testid="install-commands"
        >
          <div
            role="tablist"
            :aria-label="$t('onboarding.install.methods')"
            class="flex flex-wrap gap-1 border-b border-border p-2"
          >
            <button
              v-for="(m, i) in methods"
              :id="`tab-${m}`"
              :key="m"
              ref="tabs"
              type="button"
              role="tab"
              :aria-selected="method === m"
              :aria-controls="`panel-${m}`"
              :tabindex="method === m ? 0 : -1"
              :data-testid="`tab-${m}`"
              :class="[
                'min-h-11 rounded-control px-4 text-14 transition-colors lg:min-h-9',
                method === m
                  ? 'bg-surface-3 font-semibold text-text'
                  : 'text-text-muted hover:bg-surface-2 hover:text-text',
              ]"
              @click="method = m"
              @keydown="onTabKey($event, i)"
            >
              {{ $t(`onboarding.install.method.${m}`) }}
            </button>
          </div>
          <div
            :id="`panel-${method}`"
            role="tabpanel"
            :aria-labelledby="`tab-${method}`"
            class="flex flex-col gap-3.5 p-4 md:p-5"
          >
            <pre
              class="overflow-x-auto rounded-control border border-border bg-bg px-4 py-3.5 font-mono text-13 leading-relaxed text-text"
              data-testid="install-command"
            ><code>{{ command }}</code></pre>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <span class="text-13 text-text-muted">{{
                $t(`onboarding.install.note.${method}`)
              }}</span>
              <BaseButton variant="secondary" data-testid="copy-command" @click="copyCommand">
                <Check
                  v-if="copyState === 'copied'"
                  class="size-4 text-ok-text"
                  aria-hidden="true"
                />
                <span aria-live="polite">{{
                  copyState === 'copied'
                    ? $t('onboarding.install.copied')
                    : copyState === 'failed'
                      ? $t('common.copyFailed')
                      : $t('onboarding.install.copy')
                }}</span>
              </BaseButton>
            </div>
          </div>
        </div>
        <div
          v-else
          class="flex flex-col items-start gap-3 rounded-card border border-border bg-surface-1 p-5"
          data-testid="install-lost"
        >
          <p class="text-14 text-text-muted">{{ $t('onboarding.install.lost') }}</p>
          <p v-if="reissueError" class="text-13 text-critical-text" role="alert">
            {{ $t('clusters.errors.generic') }}
          </p>
          <BaseButton variant="secondary" :loading="reissuing" @click="reissue">
            {{ $t('onboarding.install.reissue') }}
          </BaseButton>
        </div>

        <!-- 3. Where should alerts go? (optional, once data arrives) -->
        <section
          v-if="ready"
          class="flex flex-col gap-4 rounded-card border border-border bg-surface-1 p-5 md:p-6"
          data-testid="wizard-alerts"
          aria-labelledby="alerts-title"
        >
          <div class="flex flex-col gap-1.5">
            <h2 id="alerts-title" class="text-20 font-semibold">
              {{ $t('onboarding.alerts.title') }}
            </h2>
            <p class="text-14 text-text-muted">{{ $t('onboarding.alerts.intro') }}</p>
          </div>
          <p
            v-if="channels.length"
            class="flex items-center gap-2 text-14 text-ok-text"
            data-testid="alerts-set"
          >
            <Check class="size-4" aria-hidden="true" />
            {{ $t('onboarding.alerts.set', { n: channels.length }, channels.length) }}
          </p>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <button
              v-for="c in ['slack', 'telegram', 'email'] as const"
              :key="c"
              type="button"
              :aria-pressed="channel === c"
              :data-testid="`channel-${c}`"
              :class="[
                'flex min-h-11 flex-col gap-1.5 rounded-card border bg-surface-2 p-4 text-left transition-colors hover:bg-surface-3',
                channel === c ? 'border-primary' : 'border-border',
              ]"
              @click="channel = channel === c ? null : c"
            >
              <b class="text-16">{{ $t(`channels.types.${c}`) }}</b>
              <span class="text-13 wrap-anywhere text-text-muted">{{
                c === 'email'
                  ? auth.account?.emailVerified
                    ? $t('onboarding.alerts.emailVerified', { email: verifiedEmail })
                    : verifiedEmail
                  : $t(`onboarding.alerts.${c}`)
              }}</span>
            </button>
          </div>
          <TypeCard
            v-if="channel === 'slack'"
            type="slack"
            :channels="of('slack')"
            :can-manage="auth.canManage"
            :first-channel="firstChannel"
            @changed="channelAdded"
          />
          <TelegramCard
            v-else-if="channel === 'telegram'"
            :channels="of('telegram')"
            :can-manage="auth.canManage"
            :first-channel="firstChannel"
            @changed="channelAdded"
          />
          <AddChannelForm
            v-else-if="channel === 'email'"
            type="email"
            :first-channel="firstChannel"
            :initial-target="verifiedEmail"
            @created="
              channel = null;
              channelAdded();
            "
            @cancel="channel = null"
          />
        </section>

        <!-- Not connecting after 2 minutes? (SPEC §10.3) -->
        <details
          v-if="troubled"
          open
          class="group rounded-card border border-border bg-surface-1 px-4 py-3 md:px-5"
          data-testid="troubleshooting"
        >
          <summary class="flex min-h-11 cursor-pointer items-center text-16 font-semibold">
            {{ $t('onboarding.trouble.title') }}
          </summary>
          <div class="flex flex-col gap-3 pt-2 pb-2 text-14 leading-relaxed text-text-muted">
            <p>{{ $t('onboarding.trouble.run') }}</p>
            <CodeBlock
              :label="$t('onboarding.trouble.diagnostics')"
              :code="$t(`onboarding.trouble.commands.${currentKind}`)"
            />
            <ul class="flex list-disc flex-col gap-1.5 pl-5">
              <li>
                <b class="text-text">{{ $t('onboarding.trouble.egress.title') }}</b>
                {{ $t('onboarding.trouble.egress.body', { host: ingestHost }) }}
              </li>
              <li>
                <b class="text-text">{{ $t('onboarding.trouble.token.title') }}</b>
                {{ $t('onboarding.trouble.token.body') }}
              </li>
              <template v-if="currentKind === 'kubernetes'">
                <li>
                  <b class="text-text">{{ $t('onboarding.trouble.podSecurity.title') }}</b>
                  {{ $t('onboarding.trouble.podSecurity.body') }}
                  <code class="mt-1 block font-mono wrap-anywhere text-text">{{
                    podSecurityFix
                  }}</code>
                </li>
              </template>
              <template v-else>
                <li v-for="k in ['noSystemd', 'other', 'cgroupV1', 'proxy', 'socket']" :key="k">
                  <b class="text-text">{{ $t(`onboarding.trouble.${k}.title`) }}</b>
                  {{ $t(`onboarding.trouble.${k}.body`) }}
                </li>
              </template>
              <li>
                <b class="text-text">{{ $t('onboarding.trouble.kernel.title') }}</b>
                {{ $t('onboarding.trouble.kernel.body') }}
              </li>
            </ul>
            <a
              :href="helpHref"
              class="inline-flex min-h-11 items-center gap-2 self-start font-semibold text-link hover:text-primary-hover"
              data-testid="help-installing"
              @click="funnel('onboarding_help_opened', { kind: currentKind })"
            >
              <Mail class="size-4" aria-hidden="true" />{{ $t('onboarding.trouble.help') }}
            </a>
          </div>
        </details>
      </section>

      <aside class="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
        <div class="flex flex-col gap-5 rounded-card border border-border bg-surface-1 p-5 md:p-6">
          <LiveChecklist :status="status" :kind="currentKind" :since="startedAt" />
          <BaseButton
            v-if="ready"
            block
            class="pulse-twice h-12 text-16 max-lg:h-12"
            data-testid="open-dashboard"
            @click="openDashboard"
          >
            {{ $t('onboarding.install.openDashboard') }}
            <ArrowRight class="size-4" aria-hidden="true" />
          </BaseButton>
          <div v-else class="flex flex-col gap-2">
            <span
              class="flex h-12 items-center justify-center rounded-control border border-border bg-surface-2 text-16 font-semibold text-text-muted"
              data-testid="waiting-agent"
              >{{ $t('onboarding.install.waiting') }}</span
            >
            <BaseButton
              variant="ghost"
              block
              data-testid="open-dashboard-early"
              @click="openDashboard"
            >
              {{ $t('onboarding.install.skip') }}
            </BaseButton>
          </div>
        </div>
        <a
          :href="sampleUrl"
          target="_blank"
          rel="noopener"
          class="flex flex-col gap-1 rounded-card border border-border bg-surface-1 px-5 py-4 transition-colors hover:bg-surface-2"
          data-testid="sample-card"
          @click="sampleOpened"
        >
          <b class="text-16 text-text">{{ $t('onboarding.sample.waitTitle') }}</b>
          <span class="flex items-center gap-1.5 text-14 text-link">
            {{ $t('onboarding.sample.wait') }}
            <ExternalLink class="size-3.5" aria-hidden="true" />
            <span class="sr-only">{{ $t('onboarding.sample.newTab') }}</span>
          </span>
        </a>
        <RouterLink
          v-if="auth.uptime && !ready"
          :to="{ name: 'uptime-new', query: { scope: 'all' } }"
          class="flex min-h-11 items-center gap-2 rounded-card border border-border bg-surface-1 px-5 py-3 text-14 text-text transition-colors hover:bg-surface-2"
          data-testid="watch-website"
        >
          <Globe class="size-4 shrink-0 text-ok-text" aria-hidden="true" />
          <span class="min-w-0 flex-1">{{ $t('onboarding.install.meanwhile') }}</span>
          <ArrowRight class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
        </RouterLink>
      </aside>
    </main>
  </div>
</template>
