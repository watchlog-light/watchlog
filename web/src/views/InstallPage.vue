<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, Check, ChevronLeft, Copy, LoaderCircle } from '@lucide/vue';
import type { OnboardingStatus } from '@watchlog/api-types';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError } from '@/api/client';
import { funnel, type InstallKind } from '@/api/cloud';
import ActivationHeader from '@/components/activation/ActivationHeader.vue';
import EmailSteps from '@/components/activation/EmailSteps.vue';
import ResendVerification from '@/components/cloud/ResendVerification.vue';
import VerifyCode from '@/components/cloud/VerifyCode.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { useCopy } from '@/composables/useCopy';
import { useOnboardingStatus } from '@/composables/useOnboardingStatus';
import { useProOffer } from '@/composables/useProOffer';
import { recordEmailLink, startInstall } from '@/lib/activation';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useStartStore, type ShownInstall } from '@/stores/start';

// The install page (ADR-311, design 1b): three steps, about two minutes. `?kind=` makes the
// cluster or fleet behind the scenes with a default name (or takes one made earlier and never
// connected) and moves to `?id=`; `?id=` (also our emails' links) shows that one's command
// with a fresh key when this tab hasn't one. Copy ticks step 1; the first agent's report ticks
// step 3 and the page moves on to the result by itself. Two minutes after the copy with nothing
// connected, the amber box lists the usual causes. `?send=teammate` focuses "Email the steps".
const NOT_CONNECTED_AFTER_MS = 2 * 60 * 1000;
const MOVE_ON_AFTER_MS = 1500;
const CHART_SOURCE =
  'https://github.com/watchlog-light/watchlog/tree/main/deploy/helm/watchlog-agent';
const SCRIPT_SOURCE =
  'https://github.com/watchlog-light/watchlog/blob/main/deploy/linux/install.sh';

const { t } = useI18n();
const auth = useAuthStore();
const start = useStartStore();
const clusters = useClustersStore();
const offer = useProOffer();
const route = useRoute();
const router = useRouter();

const id = computed(() => (typeof route.query.id === 'string' ? route.query.id : null));
const asked = computed<InstallKind | null>(() =>
  route.query.kind === 'kubernetes' || route.query.kind === 'server' ? route.query.kind : null,
);
const send = computed(() => route.query.send === 'teammate' || route.query.send === 'me');
const shown = ref<ShownInstall | null>(null);
const kind = computed<InstallKind>(() => shown.value?.kind ?? asked.value ?? 'server');
const phase = ref<'making' | 'verify' | 'ready' | 'error'>('making');
const failure = ref('');

async function make() {
  phase.value = 'making';
  failure.value = '';
  if (id.value) return void (await resume(id.value));
  if (!asked.value) return void (await router.replace({ name: 'welcome' }));
  // Nothing is made before the address is verified (ADR-311): the code first, no refused call.
  if (auth.account && !auth.account.emailVerified) return void (phase.value = 'verify');
  const s = await start.ensure();
  const r = await startInstall(asked.value, auth.user?.org.slug, s?.pending ?? []);
  if (r.ok) {
    shown.value = r.shown;
    start.shown = r.shown;
    start.stale();
    phase.value = 'ready';
    await router.replace({ query: { ...route.query, kind: undefined, id: r.shown.id } });
    void clusters.load().catch(() => undefined);
    return;
  }
  fail(r.reason, r.error);
}

/** A cluster made earlier: the command shown in this tab, or one with a new key. */
async function resume(clusterId: string) {
  if (start.shown?.id === clusterId) {
    shown.value = start.shown;
    phase.value = 'ready';
    return;
  }
  await clusters.load().catch(() => undefined);
  const c = clusters.list.find((x) => x.id === clusterId);
  if (!c) return fail('gone');
  try {
    const res = await api<{ install: ShownInstall['install'] }>(
      `/clusters/${encodeURIComponent(clusterId)}/tokens`,
      { method: 'POST' },
    );
    shown.value = { id: c.id, name: c.name, kind: c.kind, install: res.install };
    start.shown = shown.value;
    phase.value = 'ready';
  } catch (err) {
    fail(err instanceof ApiError && err.status === 403 ? 'forbidden' : 'error', err);
  }
}

async function fail(reason: string, err?: unknown) {
  if (reason === 'verify') {
    phase.value = 'verify';
    return;
  }
  phase.value = 'error';
  failure.value =
    reason === 'limit'
      ? ((await offer.limitMessageFresh(err)) ?? t('activation.install.failed'))
      : reason === 'forbidden'
        ? t('activation.install.forbidden')
        : reason === 'gone'
          ? t('activation.install.gone')
          : t('activation.install.failed');
}

onMounted(() => {
  recordEmailLink(route.query);
  void make();
});
watch(
  () => phase.value === 'ready' && shown.value?.kind,
  (k) => {
    if (k) funnel('install_page_seen', { kind: k });
  },
);

// ------------------------------------------------------------------ the command
const method = computed(() => (kind.value === 'kubernetes' ? 'helm' : 'script'));
const command = computed(() => shown.value?.install?.[method.value] ?? '');
const { copy } = useCopy();
const copiedAt = ref<number | null>(null);
async function copyCommand() {
  await copy(command.value);
  copiedAt.value ??= Date.now();
  funnel('install_command_copied', { method: method.value, kind: kind.value });
}
/** The script this command runs, where this server serves it; else its source. */
const sourceUrl = computed(() => {
  if (kind.value === 'kubernetes') return CHART_SOURCE;
  const m = /https?:\/\/[^\s'"]+\/install\.sh/.exec(command.value);
  return m ? m[0] : SCRIPT_SOURCE;
});
const sourceOpened = () => funnel('script_link_opened', { kind: kind.value });

// ------------------------------------------------------------------ connecting
const { status } = useOnboardingStatus(computed(() => (phase.value === 'ready' ? id.value : null)));
const checked = ref<OnboardingStatus | null>(null);
const heard = computed(() =>
  [status.value, checked.value].some(
    (s) => s?.steps.find((x) => x.id === 'agent')?.state === 'done',
  ),
);
const now = ref(Date.now());
const clock = setInterval(() => (now.value = Date.now()), 1000);
let leave: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  clearInterval(clock);
  clearTimeout(leave);
});
watch(heard, (h) => {
  if (!h || !id.value) return;
  start.stale();
  const to = id.value;
  leave = setTimeout(
    () => void router.replace({ name: 'welcome-result', query: { id: to } }),
    MOVE_ON_AFTER_MS,
  );
});
const notConnected = computed(
  () =>
    !heard.value && copiedAt.value !== null && now.value - copiedAt.value >= NOT_CONNECTED_AFTER_MS,
);
watch(notConnected, (on) => {
  if (on) funnel('not_connected_shown', { kind: kind.value });
});
const checking = ref(false);
const checkedNothing = ref(false);
async function checkAgain() {
  if (!id.value) return;
  checking.value = true;
  checkedNothing.value = false;
  try {
    checked.value = await api<OnboardingStatus>(
      `/clusters/${encodeURIComponent(id.value)}/onboarding-status`,
    );
    checkedNothing.value = !heard.value;
  } catch {
    checkedNothing.value = true;
  } finally {
    checking.value = false;
  }
}
const helpHref = computed(() => {
  const subject = t('activation.install.help.subject', {
    kind: t(`activation.kind.${kind.value}`),
  });
  const body = t('onboarding.trouble.helpBody', {
    id: id.value ?? '',
    kind: t(`clusters.kind.${kind.value}`),
  });
  return `mailto:${auth.cloud?.supportEmail ?? ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
});

const step = (n: 1 | 2 | 3): 'done' | 'current' | 'next' => {
  if (n === 1) return copiedAt.value !== null ? 'done' : 'current';
  if (n === 2) return heard.value ? 'done' : copiedAt.value !== null ? 'current' : 'next';
  return heard.value ? 'done' : 'next';
};
const own = computed(() => start.state?.email ?? auth.account?.email ?? auth.user?.email ?? '');
</script>

<template>
  <div class="flex min-h-screen flex-col bg-bg text-text">
    <ActivationHeader />
    <main
      class="mx-auto flex w-full max-w-[1088px] flex-1 flex-col gap-6 px-4 pt-4 pb-12 md:px-6"
      data-testid="install"
      :data-kind="kind"
    >
      <RouterLink
        :to="{ name: 'welcome' }"
        class="inline-flex min-h-11 items-center gap-1.5 self-start text-14 text-text-muted hover:text-text"
        data-testid="install-back"
      >
        <ChevronLeft class="size-4" aria-hidden="true" />
        {{ $t('activation.install.back') }}
      </RouterLink>
      <div class="flex flex-col gap-2">
        <h1 class="text-26 leading-tight font-semibold tracking-tight md:text-32">
          {{ $t('activation.install.title') }}
        </h1>
        <p class="text-16 text-text-muted">{{ $t(`activation.install.intro.${kind}`) }}</p>
      </div>

      <div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_368px]">
        <ol class="flex flex-col">
          <!-- 1. Copy the command -->
          <li class="relative flex gap-4 pb-7" :data-state="step(1)" data-testid="install-step-1">
            <span
              class="absolute top-9 bottom-0 left-[17px] w-px bg-border-strong"
              aria-hidden="true"
            />
            <span
              :class="[
                'z-[1] flex size-9 shrink-0 items-center justify-center rounded-full text-14 font-semibold',
                step(1) === 'done'
                  ? 'bg-primary text-on-primary'
                  : 'bg-primary text-on-primary ring-4 ring-primary-soft',
              ]"
            >
              <Check v-if="step(1) === 'done'" class="size-4" aria-hidden="true" />
              <template v-else>1</template>
              <span class="sr-only">{{ $t(`activation.install.state.${step(1)}`) }}</span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
              <div>
                <h2 class="text-16 font-semibold">{{ $t('activation.install.copy.title') }}</h2>
                <p class="text-14 text-text-muted">{{ $t('activation.install.copy.body') }}</p>
              </div>
              <div
                v-if="phase === 'making'"
                class="flex items-center gap-2 rounded-card border border-border bg-surface-1 p-4 text-14 text-text-muted"
                data-testid="install-making"
              >
                <LoaderCircle class="size-4 motion-safe:animate-spin" aria-hidden="true" />
                {{ $t('activation.install.making') }}
              </div>
              <section
                v-else-if="phase === 'verify'"
                class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-4"
                data-testid="install-verify"
              >
                <h3 class="text-14 font-semibold">{{ $t('activation.install.verifyTitle') }}</h3>
                <p class="text-13 text-text-muted">
                  {{ $t('onboarding.website.verifyBody', { email: auth.account?.email ?? '' }) }}
                </p>
                <VerifyCode compact @verified="make" />
                <ResendVerification compact class="items-start" />
              </section>
              <div
                v-else-if="phase === 'error'"
                class="flex flex-col items-start gap-3 rounded-card border border-border bg-surface-1 p-4"
                role="alert"
                data-testid="install-error"
              >
                <p class="text-14 text-critical-text">{{ failure }}</p>
                <BaseButton variant="secondary" @click="make">{{
                  $t('activation.install.retry')
                }}</BaseButton>
              </div>
              <div
                v-else
                class="flex items-start gap-3 rounded-card border border-primary-border bg-surface-1 p-4 max-sm:flex-col"
              >
                <pre
                  class="min-w-0 flex-1 self-center font-mono text-13 leading-relaxed break-all whitespace-pre-wrap text-text"
                  data-testid="install-command"
                ><span class="text-ok-text select-none" aria-hidden="true">$ </span>{{ command }}</pre>
                <BaseButton
                  class="h-11 shrink-0 max-sm:w-full"
                  data-testid="install-copy"
                  @click="copyCommand"
                >
                  <Check v-if="copiedAt !== null" class="size-4" aria-hidden="true" />
                  <Copy v-else class="size-4" aria-hidden="true" />
                  <span aria-live="polite">{{
                    copiedAt !== null
                      ? $t('activation.install.copied')
                      : $t('activation.install.copyButton')
                  }}</span>
                </BaseButton>
              </div>
              <RouterLink
                v-if="phase === 'ready' && id"
                :to="{ name: 'onboarding', query: { id } }"
                class="inline-flex min-h-11 items-center self-start text-13 text-text-muted underline underline-offset-2 hover:text-text"
                data-testid="install-other-ways"
              >
                {{ $t(`activation.install.otherWays.${kind}`) }}
              </RouterLink>
            </div>
          </li>

          <!-- 2. Paste it -->
          <li class="relative flex gap-4 pb-7" :data-state="step(2)" data-testid="install-step-2">
            <span
              class="absolute top-9 bottom-0 left-[17px] w-px bg-border-strong"
              aria-hidden="true"
            />
            <span
              :class="[
                'z-[1] flex size-9 shrink-0 items-center justify-center rounded-full border text-14 font-semibold',
                step(2) === 'done'
                  ? 'border-primary bg-primary text-on-primary'
                  : step(2) === 'current'
                    ? 'border-primary bg-bg text-text ring-4 ring-primary-soft'
                    : 'border-border-strong bg-bg text-text-muted',
              ]"
            >
              <Check v-if="step(2) === 'done'" class="size-4" aria-hidden="true" />
              <template v-else>2</template>
              <span class="sr-only">{{ $t(`activation.install.state.${step(2)}`) }}</span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
              <div>
                <h2 class="text-16 font-semibold">
                  {{ $t(`activation.install.paste.title.${kind}`) }}
                </h2>
                <p class="text-14 text-text-muted">
                  {{ $t(`activation.install.paste.body.${kind}`) }}
                </p>
              </div>
              <div class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-4">
                <h3 class="font-mono text-11 tracking-widest text-text-muted uppercase">
                  {{ $t('activation.install.does.title') }}
                </h3>
                <ul class="flex flex-col gap-2 text-14">
                  <li v-for="n in 3" :key="n" class="flex gap-2.5">
                    <Check class="mt-0.5 size-4 shrink-0 text-ok-text" aria-hidden="true" />
                    <span>{{ $t(`activation.install.does.${kind}.${n}`) }}</span>
                  </li>
                </ul>
                <a
                  :href="sourceUrl"
                  target="_blank"
                  rel="noopener"
                  class="inline-flex min-h-11 items-center self-start text-13 text-text-muted underline underline-offset-2 hover:text-text"
                  data-testid="install-source"
                  @click="sourceOpened"
                >
                  {{ $t(`activation.install.does.source.${kind}`) }}
                  <span class="sr-only">{{ $t('onboarding.sample.newTab') }}</span>
                </a>
              </div>
            </div>
          </li>

          <!-- 3. Watch it connect -->
          <li class="flex gap-4" :data-state="step(3)" data-testid="install-step-3">
            <span
              :class="[
                'z-[1] flex size-9 shrink-0 items-center justify-center rounded-full border text-14 font-semibold',
                step(3) === 'done'
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-strong bg-bg text-text-muted',
              ]"
            >
              <Check v-if="step(3) === 'done'" class="size-4" aria-hidden="true" />
              <template v-else>3</template>
              <span class="sr-only">{{ $t(`activation.install.state.${step(3)}`) }}</span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
              <div>
                <h2 class="text-16 font-semibold">{{ $t('activation.install.watch.title') }}</h2>
                <p class="text-14 text-text-muted">{{ $t('activation.install.watch.body') }}</p>
              </div>
              <div
                class="flex items-center gap-3 rounded-card border border-border bg-surface-1 p-4"
                aria-live="polite"
                data-testid="install-waiting"
                :data-heard="heard"
              >
                <span
                  v-if="heard"
                  class="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary"
                  aria-hidden="true"
                >
                  <Check class="size-3" />
                </span>
                <span
                  v-else
                  class="relative flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-soft"
                  aria-hidden="true"
                >
                  <span class="size-2.5 rounded-full bg-ok motion-safe:animate-pulse" />
                </span>
                <span class="flex flex-col">
                  <b class="text-14 font-semibold">{{
                    heard
                      ? $t('activation.install.watch.heard', { name: shown?.name ?? '' })
                      : $t(`activation.install.watch.waiting.${kind}`)
                  }}</b>
                  <span v-if="!heard" class="text-13 text-text-muted">{{
                    $t('activation.install.watch.nothingToClick')
                  }}</span>
                </span>
              </div>
            </div>
          </li>
        </ol>

        <aside class="flex flex-col gap-4">
          <section
            class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
            aria-labelledby="install-later-title"
          >
            <div>
              <h2 id="install-later-title" class="text-16 font-semibold">
                {{ $t('activation.install.later.title') }}
              </h2>
              <p class="text-14 text-text-muted">{{ $t('activation.install.later.body') }}</p>
            </div>
            <EmailSteps
              :cluster-id="phase === 'ready' ? id : null"
              :to="route.query.send === 'teammate' ? '' : own"
              :focus="send && phase === 'ready'"
              remind
            />
          </section>
          <RouterLink
            :to="{ name: 'get-started' }"
            class="flex min-h-11 items-center justify-between gap-3 rounded-card border border-border bg-surface-1 px-5 py-4 text-14 font-semibold text-text transition-colors hover:bg-surface-2"
            data-testid="install-later"
          >
            {{ $t('activation.install.takeMeIn') }}
            <ArrowRight class="size-4" aria-hidden="true" />
          </RouterLink>
        </aside>
      </div>

      <section
        v-if="notConnected"
        class="flex flex-col gap-4 rounded-card border border-warning/50 bg-warning/10 p-5"
        role="status"
        data-testid="install-not-connected"
      >
        <h2 class="text-16 font-semibold">{{ $t('activation.install.notConnected.title') }}</h2>
        <div class="grid gap-4 md:grid-cols-3">
          <div v-for="n in 3" :key="n" class="flex flex-col gap-1">
            <b class="text-14 font-semibold">{{
              $t(`activation.install.notConnected.${kind}.${n}.title`)
            }}</b>
            <span class="text-13 text-text-muted">{{
              $t(`activation.install.notConnected.${kind}.${n}.body`)
            }}</span>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <BaseButton
            variant="secondary"
            :loading="checking"
            data-testid="install-check-again"
            @click="checkAgain"
            >{{ $t('activation.install.notConnected.check') }}</BaseButton
          >
          <a
            :href="helpHref"
            class="inline-flex min-h-11 items-center text-14 font-medium text-text underline underline-offset-2"
            data-testid="install-help"
            >{{ $t('activation.install.notConnected.help') }}</a
          >
          <span class="text-13 text-text-muted">{{
            $t('activation.install.notConnected.helpWho')
          }}</span>
        </div>
        <p v-if="checkedNothing" class="text-13 text-text-muted" data-testid="install-checked">
          {{ $t('activation.install.notConnected.still') }}
        </p>
      </section>
    </main>
  </div>
</template>
