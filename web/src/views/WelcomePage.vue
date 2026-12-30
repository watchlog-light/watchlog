<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, Box, Globe, LoaderCircle, Lock, PlayCircle, Server } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { funnel, type StartPick } from '@/api/cloud';
import ActivationHeader from '@/components/activation/ActivationHeader.vue';
import EmailSteps from '@/components/activation/EmailSteps.vue';
import StartArt from '@/components/activation/StartArt.vue';
import WebsiteCheck from '@/components/activation/WebsiteCheck.vue';
import { firstName, recordEmailLink } from '@/lib/activation';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import { useStartStore } from '@/stores/start';

// The welcome page (ADR-311, design 1): "What should we watch first?" A website or an API
// (where Uptime runs: checked at once, nothing to install), a Kubernetes cluster, or Linux
// servers and Docker; or straight in, or the live demo. Without Uptime (self-hosted) the two
// agent boxes only, neither marked first. `?send=me|teammate` (the welcome email's links)
// opens "Email the steps" above the boxes. Back from Stripe with the payment made
// (`?checkout=done`, ADR-363) it says "Pro is on" first; when Stripe's word is a few seconds late
// it looks again by itself, and never says Free meanwhile.
const auth = useAuthStore();
const plan = usePlanStore();
const start = useStartStore();
const route = useRoute();

const name = computed(() => firstName(auth.user));
const send = computed(() =>
  route.query.send === 'me' || route.query.send === 'teammate' ? route.query.send : null,
);
const own = computed(() => start.state?.email ?? auth.account?.email ?? auth.user?.email ?? '');
const sampleUrl = computed(() => auth.cloud?.sampleUrl ?? 'https://demo.watchlog.io');
const pick = (start: StartPick) => funnel('start_picked', { start });

const paid = computed(() => route.query.checkout === 'done');
const proOn = computed(() => !!plan.info && plan.info.plan !== 'free');
/** Every 2 seconds in the first minute, then every 10. */
const LOOK_MS = 2_000;
const LOOK_LATER_MS = 10_000;
const LATE_AFTER = 30;
const looks = ref(0);
let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;
async function look() {
  await plan.load();
  if (left || proOn.value) return;
  looks.value++;
  timer = setTimeout(look, looks.value < LATE_AFTER ? LOOK_MS : LOOK_LATER_MS);
}
onBeforeUnmount(() => {
  left = true;
  clearTimeout(timer);
});
const status = computed(() => {
  if (!paid.value) return 'ready';
  if (proOn.value) return 'proOn';
  return looks.value < LATE_AFTER ? 'proTurningOn' : 'proWaiting';
});

onMounted(() => {
  funnel('welcome_seen');
  if (paid.value) void look();
  recordEmailLink(route.query);
  void start.ensure();
});

const AGENTS = [
  { kind: 'kubernetes', pick: 'kubernetes', icon: Box },
  { kind: 'server', pick: 'servers', icon: Server },
] as const;
</script>

<template>
  <div class="flex min-h-screen flex-col bg-bg text-text">
    <ActivationHeader />
    <main
      class="mx-auto flex w-full max-w-[1120px] flex-1 flex-col items-center gap-8 px-4 pt-6 pb-12 md:px-6 md:pt-10"
      data-testid="welcome"
    >
      <div class="flex flex-col items-center gap-4 text-center">
        <span
          class="inline-flex items-center gap-2 rounded-full border border-primary-border bg-primary-soft px-3 py-1 text-13 text-ok-text"
          :role="paid ? 'status' : undefined"
          data-testid="welcome-status"
        >
          <LoaderCircle
            v-if="paid && !proOn"
            class="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span v-else class="size-2 rounded-full bg-ok" aria-hidden="true" />
          {{ $t(`activation.welcome.${status}`) }}
        </span>
        <h1
          class="max-w-[22ch] text-26 leading-tight font-semibold tracking-tight md:max-w-none md:text-32 lg:text-48"
          data-testid="welcome-title"
        >
          {{ name ? $t('activation.welcome.titleName', { name }) : $t('activation.welcome.title') }}
        </h1>
        <p class="text-16 text-text-muted">{{ $t('activation.welcome.intro') }}</p>
      </div>

      <section
        v-if="send"
        class="flex w-full max-w-[460px] flex-col gap-3 rounded-card border border-border bg-surface-1 p-5"
        data-testid="welcome-send"
        aria-labelledby="welcome-send-title"
      >
        <h2 id="welcome-send-title" class="text-16 font-semibold">
          {{ $t(`activation.welcome.send.${send}`) }}
        </h2>
        <EmailSteps :cluster-id="null" :to="send === 'me' ? own : ''" pick-kind focus />
      </section>

      <div
        :class="[
          'grid w-full gap-4 md:gap-5',
          auth.uptime ? 'lg:grid-cols-3' : 'mx-auto max-w-[760px] md:grid-cols-2',
        ]"
      >
        <section
          v-if="auth.uptime"
          class="flex flex-col gap-4 rounded-card border border-primary-border bg-surface-1 p-5 shadow-[0_0_48px_-12px_var(--color-primary-glow)]"
          data-testid="welcome-website"
          aria-labelledby="welcome-website-title"
        >
          <StartArt kind="website" />
          <div class="flex flex-col gap-2">
            <h2 id="welcome-website-title" class="flex items-center gap-2 text-20 font-semibold">
              <Globe class="size-5 text-ok-text" aria-hidden="true" />
              {{ $t('activation.welcome.website.title') }}
            </h2>
            <span
              class="self-start rounded-full border border-primary-border px-2.5 py-0.5 font-mono text-11 tracking-wider text-ok-text uppercase"
              >{{ $t('activation.welcome.website.tag') }}</span
            >
          </div>
          <p class="text-14 text-text-muted">{{ $t('activation.welcome.website.body') }}</p>
          <WebsiteCheck pick class="mt-auto" />
        </section>

        <section
          v-for="a in AGENTS"
          :key="a.kind"
          class="flex flex-col gap-4 rounded-card border border-border bg-surface-1 p-5"
          :data-testid="`welcome-${a.kind}`"
          :aria-labelledby="`welcome-${a.kind}-title`"
        >
          <StartArt :kind="a.kind" />
          <div class="flex flex-col gap-2">
            <h2
              :id="`welcome-${a.kind}-title`"
              class="flex items-center gap-2 text-20 font-semibold"
            >
              <component :is="a.icon" class="size-5 text-text-muted" aria-hidden="true" />
              {{ $t(`activation.welcome.${a.kind}.title`) }}
            </h2>
            <span
              class="self-start rounded-full border border-border-strong px-2.5 py-0.5 font-mono text-11 tracking-wider text-text-muted uppercase"
              >{{ $t('activation.welcome.agentTag') }}</span
            >
          </div>
          <p class="text-14 text-text-muted">{{ $t(`activation.welcome.${a.kind}.body`) }}</p>
          <div class="mt-auto flex flex-col items-center gap-3">
            <RouterLink
              :to="{ name: 'welcome-install', query: { kind: a.kind } }"
              class="inline-flex h-11 w-full items-center justify-center rounded-control border border-border-strong bg-bg text-14 font-semibold text-text transition-colors hover:bg-surface-2"
              :data-testid="`show-${a.kind}`"
              @click="pick(a.pick)"
            >
              {{ $t('activation.showCommand') }}
            </RouterLink>
            <RouterLink
              :to="{ name: 'welcome-install', query: { kind: a.kind, send: 'teammate' } }"
              class="inline-flex min-h-11 items-center text-13 text-text-muted underline underline-offset-2 hover:text-text"
              :data-testid="`teammate-${a.kind}`"
              @click="pick(a.pick)"
            >
              {{ $t('activation.emailTeammate') }}
            </RouterLink>
          </div>
        </section>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-x-8 gap-y-2">
        <RouterLink
          :to="{ name: 'get-started' }"
          class="inline-flex min-h-11 items-center gap-2 text-16 font-semibold text-text hover:text-primary-hover"
          data-testid="welcome-later"
          @click="pick('later')"
        >
          {{ $t('activation.welcome.later') }}
          <ArrowRight class="size-4" aria-hidden="true" />
        </RouterLink>
        <a
          :href="sampleUrl"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center gap-2 text-16 text-text-muted hover:text-text"
          data-testid="welcome-demo"
          @click="pick('demo')"
        >
          <PlayCircle class="size-4 text-ok-text" aria-hidden="true" />
          {{ $t('activation.welcome.demo') }}
          <span class="sr-only">{{ $t('onboarding.sample.newTab') }}</span>
        </a>
      </div>
      <p class="flex items-start gap-2 text-center text-13 text-text-subtle">
        <Lock class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {{ $t('activation.readOnly') }}
      </p>
    </main>
  </div>
</template>
