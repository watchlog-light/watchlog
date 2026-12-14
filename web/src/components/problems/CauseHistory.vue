<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Lock } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { api, ApiError } from '@/api/client';
import { CHAIN_ICON } from '@/components/causes/causeIcons';
import { say } from '@/lib/causes';
import { formatWhen } from '@/lib/format';
import { historySentence, ruleIcon, timelineDots, type CauseHistory } from '@/lib/problems';

// "Has this happened before?" (1.12.0, ADR-279): which likely causes came back in the last
// 30 days, resolved ones included. Pro (Cloud Pro, the demo, a licence with `pro`) gets the
// list; Cloud Free gets only a count from the server, never the rows, and a teaser over
// placeholder rows; Community (the route answers 404, or 403 for an ended licence) one quiet
// line that it is part of Pro.
const props = defineProps<{ clusterId: string }>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);

type View = { state: 'loading' } | { state: 'answer'; data: CauseHistory } | { state: 'community' };
const view = ref<View>({ state: 'loading' });
const now = ref(Date.now());
let seq = 0;

async function load() {
  const mine = ++seq;
  try {
    const data = await api<CauseHistory>(
      `/cause-history?cluster=${encodeURIComponent(props.clusterId)}`,
    );
    if (mine === seq) {
      now.value = Date.now();
      view.value = { state: 'answer', data };
    }
  } catch (err) {
    if (mine !== seq) return;
    // No ee/ module or no Pro licence: the route isn't there (404) or the licence ended (403).
    if (err instanceof ApiError && (err.status === 404 || err.status === 403))
      view.value = { state: 'community' };
    else if (view.value.state === 'loading') view.value = { state: 'community' };
  }
}
watch(() => props.clusterId, load, { immediate: true });
const timer = setInterval(() => void load(), 5 * 60_000);
onBeforeUnmount(() => clearInterval(timer));

const answer = computed(() => (view.value.state === 'answer' ? view.value.data : null));
const causes = computed(() => (answer.value?.access === 'pro' ? (answer.value.causes ?? []) : []));
const locked = computed(() => answer.value?.access === 'locked');
const days = computed(() => answer.value?.days ?? 30);
const planPage = { name: 'settings', query: { tab: 'billing' } };
const PLACEHOLDER = [0, 1, 2];
</script>

<template>
  <section
    v-if="view.state !== 'loading'"
    class="rounded-card border border-border bg-surface-1"
    aria-labelledby="cause-history-title"
    :data-state="view.state === 'community' ? 'community' : answer?.access"
    data-testid="cause-history"
  >
    <header class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-5 pb-4 md:px-8">
      <h2 id="cause-history-title" class="text-16 font-semibold text-text">
        {{ $t('problems.history.title') }}
      </h2>
      <span
        v-if="view.state === 'community' || locked"
        class="rounded-full bg-pro/12 px-2 py-px text-12 font-medium text-pro-text"
        >{{ $t('nav.pro') }}</span
      >
      <span class="text-13 text-text-muted">{{
        view.state === 'community'
          ? $t('problems.history.community')
          : $t('problems.history.sub', { days })
      }}</span>
    </header>

    <!-- Pro: one row per cause that came back. -->
    <template v-if="answer?.access === 'pro'">
      <p
        v-if="causes.length === 0"
        class="border-t border-border px-4 py-5 text-13 text-text-muted md:px-8"
        data-testid="cause-history-none"
      >
        {{ $t('problems.history.none', { days }) }}
      </p>
      <ul v-else class="divide-y divide-border border-t border-border">
        <li
          v-for="c in causes"
          :key="c.key"
          class="grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-4 py-4 md:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,22rem)] md:px-8"
          :data-rule="c.rule"
          data-testid="cause-history-row"
        >
          <span
            class="flex size-10 items-center justify-center rounded-full bg-cause-soft text-text"
            aria-hidden="true"
          >
            <component :is="CHAIN_ICON[ruleIcon(c.rule)]" class="size-4.5" :stroke-width="1.8" />
          </span>
          <div class="flex min-w-0 flex-col gap-0.5">
            <!-- In the Problems rows' words (ADR-287): its sentence, a pod by its workload. -->
            <p
              class="text-14 leading-snug font-medium break-words text-text"
              data-testid="cause-history-sentence"
            >
              {{ say(tr, historySentence(c)) }}
            </p>
            <p class="text-12 text-text-muted" data-testid="cause-history-count">
              {{
                $t(
                  'problems.history.count',
                  { n: c.count, days, last: formatWhen(c.lastAt, now) },
                  c.count,
                )
              }}<template v-if="c.open"> · {{ $t('problems.history.open') }}</template>
            </p>
          </div>
          <div
            class="relative col-span-2 h-4 md:col-span-1"
            role="img"
            :aria-label="$t('problems.history.line', { n: c.count, days }, c.count)"
            data-testid="cause-history-line"
          >
            <span class="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
            <span
              v-for="(x, i) in timelineDots(c.times, now, days)"
              :key="i"
              class="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-text"
              :style="{ left: `${x * 100}%` }"
            />
          </div>
        </li>
      </ul>
    </template>

    <!-- Cloud Free: the count only, over placeholder rows. -->
    <div
      v-else-if="locked"
      class="relative overflow-hidden border-t border-border"
      data-testid="cause-history-locked"
    >
      <ul class="pointer-events-none blur-sm select-none" aria-hidden="true">
        <li
          v-for="i in PLACEHOLDER"
          :key="i"
          class="grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-4 px-4 py-4 md:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,22rem)] md:px-8"
        >
          <span class="size-10 rounded-full bg-cause-soft" />
          <span class="flex flex-col gap-2">
            <span class="h-3 w-3/5 rounded-full bg-surface-3" />
            <span class="h-2.5 w-2/5 rounded-full bg-surface-3" />
          </span>
          <span class="relative hidden h-4 md:block">
            <span class="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
            <span
              v-for="x in [12 + i * 9, 44 - i * 5, 71 + i * 4]"
              :key="x"
              class="absolute top-1/2 size-2.5 -translate-y-1/2 rounded-full bg-text-muted"
              :style="{ left: `${x}%` }"
            />
          </span>
        </li>
      </ul>
      <div
        class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface-1/70 px-4 text-center"
      >
        <span
          class="flex size-9 items-center justify-center rounded-full border border-border-strong bg-surface-1 text-text-muted"
          aria-hidden="true"
        >
          <Lock class="size-4" />
        </span>
        <p class="text-16 font-semibold text-text">{{ $t('problems.history.lockedTitle') }}</p>
        <p class="max-w-[30rem] text-13 text-text-muted">
          {{ $t('problems.history.lockedLead', { days }) }}
        </p>
        <p class="text-13 text-text-muted" data-testid="cause-history-teaser-count">
          {{
            answer && answer.recurring > 0
              ? $t('problems.history.recurring', { n: answer.recurring, days }, answer.recurring)
              : $t('problems.history.none', { days })
          }}
        </p>
        <div class="mt-1 flex flex-wrap justify-center gap-2">
          <RouterLink
            :to="planPage"
            class="inline-flex min-h-9 items-center rounded-control bg-primary px-3.5 text-13 font-semibold text-on-primary hover:bg-primary-hover max-lg:min-h-11"
            data-testid="cause-history-upgrade"
            >{{ $t('problems.history.upgrade') }}</RouterLink
          >
          <a
            href="https://watchlog.io/pricing/"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-9 items-center rounded-control border border-border-strong px-3.5 text-13 font-semibold text-text hover:bg-surface-2 max-lg:min-h-11"
            data-testid="cause-history-compare"
            >{{ $t('problems.history.compare') }}</a
          >
        </div>
      </div>
    </div>
  </section>
</template>
