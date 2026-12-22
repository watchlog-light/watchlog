<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import type { OAuthConsent, OAuthConsentQuestion, OAuthDecision } from '@watchlog/api-types';
import { Clock, Eye, TriangleAlert, Unplug } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError, ProblemType } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import ComboBox from '@/components/ui/ComboBox.vue';
import { useNarrow } from '@/composables/useNarrow';
import { appName, documentHost, monogram, requestParams } from '@/lib/connect';
import { useAuthStore } from '@/stores/auth';

// An MCP app's sign-in (ADR-274), e.g. claude.ai or ChatGPT: who asks, where the answer goes,
// what it may read, the org in Cloud, and Allow or Deny. The page has a session (the router
// sends a visitor to sign in and back here). Until the backend has checked the app and its
// redirect, nothing goes back to the app: a problem is shown here instead.
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const narrow = useNarrow();
const { t } = useI18n();

type Problem = { kind: 'invalid'; message: string } | { kind: 'off' } | { kind: 'limit' };
const question = ref<OAuthConsentQuestion | null>(null);
const problem = ref<Problem | null>(null);
const loadFailed = ref(false);
const orgId = ref('');
const busy = ref<'allow' | 'deny' | null>(null);
const error = ref<string>();

const params = computed(() => requestParams(route.query));
const name = computed(() =>
  question.value ? (appName(question.value.client) ?? t('oauth.consent.unnamed')) : '',
);
const known = computed(() => {
  const c = question.value?.client;
  if (!c) return '';
  return c.registration === 'document'
    ? t('oauth.consent.describedAt', { host: documentHost(c.clientId) ?? c.clientId })
    : t('oauth.consent.registered');
});
const orgOptions = computed(() =>
  (question.value?.orgs ?? []).map((o) => ({ value: o.id, label: o.name })),
);
/** The ComboBox's model: null never sticks, the last choice stays. */
const orgChoice = computed<string | null>({
  get: () => orgId.value || null,
  set: (v) => {
    if (v) orgId.value = v;
  },
});
const orgName = computed(
  () => question.value?.orgs.find((o) => o.id === orgId.value)?.name ?? auth.user?.org.name ?? '',
);

/** Sends the browser to the app (or back to it with an error). */
function leave(to: string) {
  window.location.assign(to);
}

async function load() {
  loadFailed.value = false;
  try {
    const qs = new URLSearchParams(params.value).toString();
    const res = await api<OAuthConsent>(`/oauth/authorize?${qs}`);
    if (res.kind === 'redirect') return leave(res.redirectTo);
    question.value = res;
    orgId.value = res.orgId;
    if (res.limitReached) problem.value = { kind: 'limit' };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) problem.value = { kind: 'off' };
    else if (err instanceof ApiError && (err.status === 400 || err.status === 403))
      problem.value = { kind: 'invalid', message: err.message };
    else loadFailed.value = true;
  }
}

async function decide(decision: 'allow' | 'deny') {
  busy.value = decision;
  error.value = undefined;
  try {
    const res = await api<OAuthDecision>('/oauth/authorize', {
      method: 'POST',
      body: { params: params.value, decision, ...(orgId.value ? { orgId: orgId.value } : {}) },
    });
    leave(res.redirectTo);
  } catch (err) {
    busy.value = null;
    if (err instanceof ApiError && err.problem?.type === ProblemType.tokenLimit)
      problem.value = { kind: 'limit' };
    else if (err instanceof ApiError && err.status === 400)
      problem.value = { kind: 'invalid', message: err.message };
    else error.value = t('oauth.consent.failed');
  }
}

/** "Not you?": sign out, and sign in again as someone else, back to this page. */
async function switchUser() {
  await auth.logout();
  await router.replace({ name: 'login', query: { redirect: route.fullPath } });
}

onMounted(load);
</script>

<template>
  <main
    class="flex min-h-screen justify-center bg-bg px-4 py-6 lg:py-14"
    data-testid="oauth-consent"
  >
    <div class="w-full max-w-md">
      <div class="mb-8 flex items-center justify-center gap-2.5">
        <img :src="logoUrl" alt="" class="size-9" />
        <span class="text-20 font-semibold tracking-tight text-text">{{ $t('app.name') }}</span>
      </div>

      <!-- Problems: nothing is sent to the app. -->
      <section
        v-if="problem"
        class="rounded-card border border-border bg-surface-1 p-6"
        data-testid="oauth-problem"
      >
        <h1 class="text-20 font-semibold text-text">
          {{ $t(`oauth.problem.${problem.kind}.title`, { n: 20 }) }}
        </h1>
        <p class="mt-1.5 text-14 leading-relaxed text-text-muted">
          <template v-if="problem.kind === 'invalid'">
            {{ problem.message }} {{ $t('oauth.problem.invalid.after') }}
          </template>
          <template v-else>{{ $t(`oauth.problem.${problem.kind}.text`) }}</template>
        </p>
        <div v-if="problem.kind === 'limit'" class="mt-5 grid grid-cols-2 gap-2.5">
          <BaseButton
            variant="secondary"
            class="min-h-11"
            :loading="busy === 'deny'"
            data-testid="oauth-deny"
            @click="decide('deny')"
            >{{ $t('oauth.consent.deny') }}</BaseButton
          >
          <RouterLink
            :to="{ name: 'settings', query: { tab: 'tokens' } }"
            class="inline-flex min-h-11 items-center justify-center rounded-control bg-page-cta px-4 text-14 font-semibold text-page-on-cta hover:opacity-90"
            >{{ $t('oauth.problem.limit.action') }}</RouterLink
          >
        </div>
        <RouterLink
          v-else
          to="/"
          class="mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-control border border-border-strong text-14 font-medium text-text hover:bg-surface-2"
          >{{ $t('oauth.problem.home') }}</RouterLink
        >
      </section>

      <section
        v-else-if="loadFailed"
        class="rounded-card border border-border bg-surface-1 p-6"
        role="alert"
      >
        <h1 class="text-20 font-semibold text-text">{{ $t('oauth.consent.loadFailed') }}</h1>
        <BaseButton variant="secondary" class="mt-5 min-h-11 w-full" @click="load">{{
          $t('common.retry')
        }}</BaseButton>
      </section>

      <section
        v-else-if="question"
        class="rounded-card border border-border bg-surface-1 p-6"
        aria-labelledby="oauth-title"
      >
        <div class="flex items-center gap-3">
          <span
            class="flex size-11 shrink-0 items-center justify-center rounded-card border border-border bg-surface-2 text-16 font-semibold text-text"
            aria-hidden="true"
            >{{ monogram(name) }}</span
          >
          <div class="min-w-0">
            <div class="text-14 font-semibold wrap-anywhere text-text" data-testid="oauth-app">
              {{ name }}
            </div>
            <div class="text-12 text-text-muted">{{ known }}</div>
          </div>
        </div>
        <h1 id="oauth-title" class="mt-4.5 text-20 leading-snug font-semibold text-text">
          {{ $t('oauth.consent.title', { app: name }) }}
        </h1>
        <p class="mt-1.5 text-14 leading-relaxed text-text-muted">
          {{ $t('oauth.consent.reads', { app: name }) }}
        </p>

        <div class="mt-4.5 rounded-control border border-border bg-surface-2 px-3.5 py-3">
          <div class="text-11 font-semibold tracking-wider text-text-muted uppercase">
            {{
              question.redirect.local
                ? $t('oauth.consent.returnLocal')
                : $t('oauth.consent.returnTo')
            }}
          </div>
          <div
            class="mt-1 font-mono text-16 font-semibold break-all text-text"
            data-testid="oauth-redirect-host"
          >
            {{ question.redirect.host }}
          </div>
          <div class="font-mono text-12 break-all text-text-subtle">
            {{ question.redirect.uri }}
          </div>
        </div>

        <div
          v-if="question.redirect.localOnly"
          class="mt-4 flex gap-2.5 rounded-control border border-warning/40 bg-warning/8 p-3"
          data-testid="oauth-local-warning"
        >
          <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning-text" aria-hidden="true" />
          <p class="text-13 leading-normal">
            <span class="font-semibold text-text">{{ $t('oauth.consent.localTitle') }}</span>
            {{ ' ' }}
            <span class="text-text-muted">{{ $t('oauth.consent.localText') }}</span>
          </p>
        </div>

        <div v-if="question.orgs.length > 1" class="mt-4 flex flex-col gap-1.5">
          <span class="text-13 font-semibold text-text">{{ $t('oauth.consent.org') }}</span>
          <ComboBox
            v-model="orgChoice"
            :options="orgOptions"
            :label="$t('oauth.consent.org')"
            testid="oauth-org"
          />
          <span class="text-12 text-text-subtle">{{
            $t('oauth.consent.orgHint', { app: name, n: question.orgs.length })
          }}</span>
        </div>

        <p
          v-if="question.replaces"
          class="mt-4 text-13 text-text-muted"
          data-testid="oauth-replaces"
        >
          {{ $t('oauth.consent.replaces', { app: name, org: orgName }) }}
        </p>

        <ul class="mt-4 flex flex-col gap-2 text-13 text-text-muted">
          <li class="flex items-start gap-2">
            <Eye class="mt-0.5 size-3.75 shrink-0" aria-hidden="true" />
            <span>{{ $t('oauth.consent.readOnly') }}</span>
          </li>
          <li class="flex items-start gap-2">
            <Clock class="mt-0.5 size-3.75 shrink-0" aria-hidden="true" />
            <span>{{
              question.offline ? $t('oauth.consent.stays') : $t('oauth.consent.hour')
            }}</span>
          </li>
          <li class="flex items-start gap-2">
            <Unplug class="mt-0.5 size-3.75 shrink-0" aria-hidden="true" />
            <span>{{ $t('oauth.consent.disconnect') }}</span>
          </li>
        </ul>

        <p v-if="error" class="mt-4 text-13 text-critical-text" role="alert">{{ error }}</p>
        <div :class="['mt-5.5 gap-2.5', narrow ? 'flex flex-col-reverse' : 'grid grid-cols-2']">
          <BaseButton
            variant="secondary"
            class="min-h-11"
            :loading="busy === 'deny'"
            :disabled="busy === 'allow'"
            data-testid="oauth-deny"
            @click="decide('deny')"
            >{{ $t('oauth.consent.deny') }}</BaseButton
          >
          <button
            type="button"
            class="inline-flex min-h-11 items-center justify-center rounded-control bg-page-cta px-4 text-14 font-semibold text-page-on-cta hover:opacity-90 disabled:opacity-60"
            :disabled="busy !== null"
            :aria-busy="busy === 'allow'"
            data-testid="oauth-allow"
            @click="decide('allow')"
          >
            {{ $t('oauth.consent.allow') }}
          </button>
        </div>
        <p class="mt-3.5 text-center text-12 text-text-subtle">
          {{ $t('oauth.consent.signedInAs', { email: auth.user?.email ?? '' }) }} ·
          <button
            type="button"
            class="inline-flex min-h-6 items-center text-link hover:underline max-lg:min-h-11"
            @click="switchUser"
          >
            {{ $t('oauth.consent.notYou') }}
          </button>
        </p>
      </section>
    </div>
  </main>
</template>
