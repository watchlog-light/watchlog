<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight, Box, Check, Lock, Server } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { funnel } from '@/api/cloud';
import EmailSteps from '@/components/activation/EmailSteps.vue';
import WebsiteCheck from '@/components/activation/WebsiteCheck.vue';
import { recordEmailLink } from '@/lib/activation';
import { useAuthStore } from '@/stores/auth';
import { useStartStore } from '@/stores/start';

// Get started (ADR-311, design 3): the first item in the sidebar until its items are done,
// and the landing page until one of the first two is. Check a website or an API (where Uptime
// runs), install the agent, choose where alerts go; a finished item shows a tick and folds.
// Beside them, the live demo and "Stuck on something?".
const auth = useAuthStore();
const start = useStartStore();
const route = useRoute();
const router = useRouter();

const s = computed(() => start.state);
type Item = 'website' | 'agent' | 'alerts';
const items = computed<Item[]>(() =>
  s.value?.items.website ? ['website', 'agent', 'alerts'] : ['agent', 'alerts'],
);
const done = (i: Item) => !!s.value?.items[i]?.done;
/** A website checked or an agent connected: something to look at already. */
const started = computed(() => done('website') || done('agent'));
const progress = computed(() => (s.value ? s.value.done / s.value.total : 0));
const sampleUrl = computed(() => auth.cloud?.sampleUrl ?? 'https://demo.watchlog.io');
const supportEmail = computed(() => auth.cloud?.supportEmail ?? '');
const teammate = ref(false);

onMounted(async () => {
  recordEmailLink(route.query);
  funnel('get_started_seen');
  const state = await start.load();
  // Nothing left to do here (an old link, or all three done): the app's home.
  if (state && state.done >= state.total) await router.replace({ path: '/' });
});
</script>

<template>
  <div
    class="mx-auto grid w-full max-w-[1200px] items-start gap-6 px-4 py-6 md:px-8 md:py-8 xl:grid-cols-[minmax(0,1fr)_396px]"
    data-testid="get-started"
  >
    <div class="flex min-w-0 flex-col gap-4">
      <div class="flex flex-col gap-3">
        <h1
          class="flex flex-wrap items-baseline gap-x-3 text-26 font-semibold tracking-tight md:text-32"
        >
          {{ $t('activation.getStarted.title') }}
          <span
            v-if="s"
            class="text-14 font-normal text-text-muted"
            data-testid="get-started-count"
            >{{ $t('activation.getStarted.count', { done: s.done, total: s.total }) }}</span
          >
        </h1>
        <div
          class="h-1 overflow-hidden rounded-full bg-surface-3"
          role="progressbar"
          :aria-valuenow="s?.done ?? 0"
          aria-valuemin="0"
          :aria-valuemax="s?.total ?? 3"
          :aria-label="$t('activation.getStarted.title')"
        >
          <span
            class="block h-full rounded-full bg-primary motion-safe:transition-[width]"
            :style="{ width: `${Math.max(3, progress * 100)}%` }"
          />
        </div>
        <p class="text-16 text-text-muted">
          {{
            started ? $t('activation.getStarted.introStarted') : $t('activation.getStarted.intro')
          }}
        </p>
      </div>

      <ol v-if="s" class="flex flex-col rounded-card border border-border bg-surface-1">
        <li
          v-for="(item, n) in items"
          :key="item"
          :class="['flex gap-4 px-5 py-5', n > 0 ? 'border-t border-border' : '']"
          :data-testid="`get-started-${item}`"
          :data-done="done(item)"
        >
          <span
            :class="[
              'flex size-7 shrink-0 items-center justify-center rounded-full text-13 font-semibold',
              done(item)
                ? 'bg-primary text-on-primary'
                : n === items.findIndex((i) => !done(i))
                  ? 'bg-text text-bg'
                  : 'border border-border-strong text-text-muted',
            ]"
          >
            <Check v-if="done(item)" class="size-4" aria-hidden="true" />
            <template v-else>{{ n + 1 }}</template>
            <span class="sr-only">{{
              done(item) ? $t('activation.install.state.done') : $t('activation.install.state.next')
            }}</span>
          </span>
          <div class="flex min-w-0 flex-1 flex-col gap-3">
            <div>
              <h2 :class="['text-16 font-semibold', done(item) ? 'text-text-muted' : '']">
                {{ $t(`activation.getStarted.${item}.title`) }}
              </h2>
              <p v-if="!done(item)" class="text-14 text-text-muted">
                {{
                  item === 'alerts'
                    ? s.items.alerts.email
                      ? $t('activation.getStarted.alerts.bodyEmail', { email: s.email })
                      : $t('activation.getStarted.alerts.body')
                    : $t(`activation.getStarted.${item}.body`)
                }}
              </p>
            </div>
            <template v-if="!done(item)">
              <template v-if="item === 'website'">
                <WebsiteCheck inline />
                <p class="text-13 text-text-muted">
                  {{ $t('activation.getStarted.website.note') }}
                </p>
              </template>
              <template v-else-if="item === 'agent'">
                <div class="flex flex-wrap items-center gap-3">
                  <RouterLink
                    v-for="k in ['kubernetes', 'server'] as const"
                    :key="k"
                    :to="{ name: 'welcome-install', query: { kind: k } }"
                    class="inline-flex h-11 items-center gap-2 rounded-control border border-border-strong bg-bg px-4 text-14 font-semibold text-text transition-colors hover:bg-surface-2 max-sm:w-full max-sm:justify-center"
                    :data-testid="`get-started-${k}`"
                  >
                    <Box v-if="k === 'kubernetes'" class="size-4" aria-hidden="true" />
                    <Server v-else class="size-4" aria-hidden="true" />
                    {{ $t(`activation.kind.${k}Long`) }}
                  </RouterLink>
                  <button
                    type="button"
                    class="inline-flex min-h-11 items-center text-13 text-text-muted underline underline-offset-2 hover:text-text"
                    :aria-expanded="teammate"
                    data-testid="get-started-teammate"
                    @click="teammate = !teammate"
                  >
                    {{ $t('activation.getStarted.agent.teammate') }}
                  </button>
                </div>
                <div v-if="teammate" class="max-w-[420px]">
                  <EmailSteps :cluster-id="null" to="" pick-kind focus />
                </div>
                <p class="flex items-center gap-2 text-13 text-text-muted">
                  <Lock class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ $t('activation.getStarted.agent.note') }}
                </p>
              </template>
              <RouterLink
                v-else
                :to="{ path: '/settings', query: { tab: 'channels' } }"
                class="inline-flex h-11 items-center gap-2 self-start rounded-control border border-border-strong bg-bg px-4 text-14 font-semibold text-text transition-colors hover:bg-surface-2"
                data-testid="get-started-channels"
              >
                {{ $t('activation.getStarted.alerts.action') }}
                <ArrowRight class="size-4" aria-hidden="true" />
              </RouterLink>
            </template>
          </div>
        </li>
      </ol>
    </div>

    <aside class="flex flex-col gap-4">
      <section class="flex flex-col gap-3 rounded-card border border-border bg-surface-1 p-5">
        <div
          class="flex h-[120px] items-end rounded-control border border-border bg-[radial-gradient(circle_at_30%_40%,var(--color-primary-soft),transparent_60%),radial-gradient(circle_at_70%_60%,color-mix(in_oklab,var(--color-critical)_22%,transparent),transparent_60%)] p-3"
          aria-hidden="true"
        >
          <span
            class="inline-flex items-center gap-1.5 rounded-full border border-critical/40 bg-bg px-2.5 py-0.5 text-12 text-critical-text"
          >
            <span class="size-1.5 rounded-full bg-critical" />
            {{ $t('activation.getStarted.demo.badge') }}
          </span>
        </div>
        <h2 class="text-16 font-semibold">{{ $t('activation.getStarted.demo.title') }}</h2>
        <p class="text-14 text-text-muted">{{ $t('activation.getStarted.demo.body') }}</p>
        <a
          :href="sampleUrl"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center gap-1.5 self-start text-14 font-semibold text-link hover:text-primary-hover"
          data-testid="get-started-demo"
          @click="funnel('sample_opened')"
        >
          {{ $t('activation.getStarted.demo.open') }}
          <ArrowRight class="size-4" aria-hidden="true" />
          <span class="sr-only">{{ $t('onboarding.sample.newTab') }}</span>
        </a>
      </section>
      <section class="flex flex-col gap-2 rounded-card border border-border bg-surface-1 p-5">
        <h2 class="text-16 font-semibold">{{ $t('activation.getStarted.stuck.title') }}</h2>
        <p class="text-14 text-text-muted">
          {{ $t('activation.getStarted.stuck.body') }}
          <template v-if="supportEmail"
            >{{ $t('activation.getStarted.stuck.write') }}{{ ' ' }}</template
          >
          <a
            v-if="supportEmail"
            :href="`mailto:${supportEmail}`"
            class="text-link underline underline-offset-2"
            >{{ supportEmail }}</a
          >
        </p>
      </section>
    </aside>
  </div>
</template>
