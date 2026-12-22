<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import logoUrl from '@watchlog/design-tokens/assets/logo.svg';
import { Check, Copy } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError, hasProblemType, ProblemType } from '@/api/client';
import { problemCode } from '@/api/cloud';
import FormAlert from '@/components/cloud/FormAlert.vue';
import ResendVerification from '@/components/cloud/ResendVerification.vue';
import VerifyCode from '@/components/cloud/VerifyCode.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import TextField from '@/components/ui/TextField.vue';
import { useCopy } from '@/composables/useCopy';
import { emailChannel } from '@/lib/email-channel';
import type { Monitor } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';

// Claim a measurement (ADR-296, design claim/3): whoever has the private report's link proves
// the domain is theirs, by a TXT record or a link sent to an address at the domain; then signs
// in or signs up; then the monitor and its history move into their org with a status page that
// stays private until they publish it. `?stop=1` is the report's "Stop measuring this address",
// with its one confirmation; `?code=` is the emailed link. A wrong or ended token is the same
// "not here" as any other.
interface ClaimInfo {
  domain: string;
  company: string;
  txtName: string;
  txtValue: string;
  historyDays: number;
  freeMonitors: number;
}
interface DnsAnswer {
  found: boolean;
  why?: 'missing' | 'other' | 'no-answer';
  proof?: string;
  checkedAt: string;
}
interface Done {
  monitorId: string;
  page: { slug: string; created: boolean; added: boolean };
}

const PROOF_MS = 24 * 3600_000;
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const token = computed(() => String(route.params.token));
const base = computed(() => `/claims/${encodeURIComponent(token.value)}`);

const info = ref<ClaimInfo | null>(null);
const gone = ref(false);
const loadError = ref('');
const stopped = ref(false);
const done = ref<Done | null>(null);
const alertsTo = ref<string | null>(null);

/** A refusal's words: the server's own for a refusal it explains, ours for the rest. */
function words(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.status >= 500) return t('claim.errors.unreachable');
    if (err.status === 429 && !err.problem?.detail) return t('claim.errors.rateLimited');
    return err.problem?.detail ?? err.message;
  }
  return t('auth.errors.generic');
}
const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;

// The proof, kept in this browser for its 24 hours so sign-up and sign-in can come between.
const proofKey = computed(() => `watchlog.claim.${token.value}`);
const proof = ref<string | null>(null);
function readProof(): string | null {
  try {
    const raw = localStorage.getItem(proofKey.value);
    if (!raw) return null;
    const p = JSON.parse(raw) as { proof?: unknown; at?: unknown };
    if (typeof p.proof !== 'string' || typeof p.at !== 'number') return null;
    return Date.now() - p.at < PROOF_MS ? p.proof : null;
  } catch {
    return null;
  }
}
function keepProof(value: string | null) {
  proof.value = value;
  try {
    if (value)
      localStorage.setItem(proofKey.value, JSON.stringify({ proof: value, at: Date.now() }));
    else localStorage.removeItem(proofKey.value);
  } catch {
    // Private windows may refuse storage: the proof still holds for this visit.
  }
}

const stopAsked = computed(() => route.query.stop === '1');
type Stage = 'loading' | 'gone' | 'stop' | 'stopped' | 'prove' | 'account' | 'complete' | 'done';
const stage = computed<Stage>(() => {
  if (stopped.value) return 'stopped';
  if (done.value) return 'done';
  if (gone.value) return 'gone';
  if (!info.value) return 'loading';
  if (stopAsked.value) return 'stop';
  if (!proof.value) return 'prove';
  return auth.user ? 'complete' : 'account';
});
// Publishing stays theirs to do: after the claim, step 3 is still the current one.
const step = computed(() => (stage.value === 'prove' ? 1 : stage.value === 'account' ? 2 : 3));
const STEPS = ['prove', 'account', 'publish'] as const;

// ---------------------------------------------------------------- proving it

const tab = ref<'dns' | 'email'>('dns');
const TABS = ['dns', 'email'] as const;
function onTabKey(e: KeyboardEvent) {
  const i = TABS.indexOf(tab.value);
  const next: Record<string, number> = { ArrowRight: 1 - i, ArrowLeft: 1 - i, Home: 0, End: 1 };
  const n = next[e.key];
  if (n === undefined) return;
  e.preventDefault();
  tab.value = TABS[n]!;
  document.getElementById(`claim-tab-${tab.value}`)?.focus();
}

const nameCopy = useCopy();
const valueCopy = useCopy();

const checking = ref(false);
const dns = ref<DnsAnswer | null>(null);
const dnsError = ref('');
const now = ref(Date.now());
const ticker = setInterval(() => (now.value = Date.now()), 5000);
onBeforeUnmount(() => clearInterval(ticker));
const ago = computed(() => {
  if (!dns.value) return '';
  const s = Math.max(0, Math.round((now.value - Date.parse(dns.value.checkedAt)) / 1000));
  if (s < 10) return t('claim.ago.now');
  if (s < 60) return t('claim.ago.seconds', { n: Math.floor(s / 5) * 5 });
  const m = Math.floor(s / 60);
  return t('claim.ago.minutes', { n: m }, m);
});
async function checkDns() {
  dnsError.value = '';
  checking.value = true;
  try {
    const res = await api<DnsAnswer>(`${base.value}/dns`, { method: 'POST' });
    dns.value = res;
    if (res.found && res.proof) keepProof(res.proof);
  } catch (err) {
    if (isGone(err)) gone.value = true;
    else dnsError.value = words(err);
  } finally {
    checking.value = false;
  }
}

const email = ref('');
const sentTo = ref('');
const sending = ref(false);
const emailError = ref('');
const confirming = ref(false);
async function sendEmail() {
  emailError.value = '';
  sending.value = true;
  try {
    await api(`${base.value}/email`, { method: 'POST', body: { email: email.value.trim() } });
    sentTo.value = email.value.trim();
  } catch (err) {
    if (isGone(err)) gone.value = true;
    else emailError.value = words(err);
  } finally {
    sending.value = false;
  }
}
function anotherAddress() {
  sentTo.value = '';
  emailError.value = '';
}

/** The emailed link, opened here: `?code=` becomes the proof, and leaves the address bar. */
async function confirmCode(code: string) {
  tab.value = 'email';
  confirming.value = true;
  try {
    const res = await api<{ proof: string }>(`${base.value}/email/confirm`, {
      method: 'POST',
      body: { code },
    });
    keepProof(res.proof);
  } catch (err) {
    if (isGone(err)) gone.value = true;
    else emailError.value = words(err);
  } finally {
    confirming.value = false;
    const rest = { ...route.query };
    delete rest.code;
    void router.replace({ query: rest });
  }
}

// ---------------------------------------------------------------- making it yours

const back = computed(() => `/claim/${token.value}`);
const signupTo = computed(() => ({ name: 'signup', query: { redirect: back.value } }));
const signinTo = computed(() => ({ name: 'login', query: { redirect: back.value } }));
const canClaim = computed(() => auth.user?.role === 'owner' || auth.user?.role === 'admin');
const orgName = computed(() => auth.user?.org.name ?? '');
const myEmail = computed(() => auth.account?.email ?? auth.user?.email);

const claiming = ref(false);
const claimError = ref('');
const needsVerify = ref(false);
const atLimit = ref(false);
async function complete() {
  claimError.value = '';
  needsVerify.value = atLimit.value = false;
  claiming.value = true;
  try {
    const res = await api<Done>(`${base.value}/complete`, {
      method: 'POST',
      body: { proof: proof.value },
    });
    keepProof(null);
    // "Alerts by email when it stops answering": the person's own email channel, as the
    // first monitor in onboarding has. Best effort; the done page says when it isn't there.
    alertsTo.value = (await alertByEmail(res.monitorId)) ? (myEmail.value ?? null) : null;
    done.value = res;
  } catch (err) {
    if (isGone(err)) {
      gone.value = true;
      keepProof(null);
    } else if (hasProblemType(err, ProblemType.emailUnverified)) {
      needsVerify.value = true;
    } else {
      atLimit.value = problemCode(err) === 'plan-limit';
      claimError.value = words(err);
      // An expired proof, or one for another page: prove the domain again.
      if (err instanceof ApiError && err.status === 403) keepProof(null);
    }
  } finally {
    claiming.value = false;
  }
}
async function verified() {
  needsVerify.value = false;
  await auth.loadAccount();
}
/**
 * The monitor's alerts by email: the person's own channel on it. A first channel is used for
 * every rule, Uptime's too, so it is enough even when the monitor can't be changed just now.
 */
async function alertByEmail(monitorId: string): Promise<boolean> {
  const channel = await emailChannel(myEmail.value, t('channels.types.email'));
  if (!channel) return false;
  try {
    const m = await api<Monitor>(`/uptime/monitors/${monitorId}`);
    if (m.channelIds.includes(channel.id)) return true;
    await api(`/uptime/monitors/${monitorId}`, {
      method: 'PATCH',
      body: {
        name: m.name,
        kind: m.kind,
        target: m.target,
        intervalS: m.intervalS,
        timeoutS: m.timeoutS,
        downAfter: m.downAfter,
        expectMin: m.expectMin,
        expectMax: m.expectMax,
        ...(m.keyword ? { keyword: m.keyword } : {}),
        checker: { kind: 'cloud' },
        channelIds: [...m.channelIds, channel.id],
      },
    });
    return true;
  } catch {
    return channel.everyRule;
  }
}
const pageWords = computed(() => {
  const p = done.value?.page;
  if (!p) return '';
  const key = p.created ? 'created' : p.added ? 'added' : 'kept';
  return t(`claim.done.${key}`, { slug: p.slug });
});

// ---------------------------------------------------------------- stopping it

const stopping = ref(false);
const stopError = ref('');
const stopTo = computed(() => ({ query: { ...route.query, stop: '1' } }));
const notStopTo = computed(() => {
  const rest = { ...route.query };
  delete rest.stop;
  return { query: rest };
});
async function stop() {
  stopError.value = '';
  stopping.value = true;
  try {
    await api(`${base.value}/stop`, { method: 'POST' });
    keepProof(null);
    stopped.value = true;
  } catch (err) {
    if (isGone(err)) gone.value = true;
    else stopError.value = words(err);
  } finally {
    stopping.value = false;
  }
}

onMounted(async () => {
  proof.value = readProof();
  try {
    info.value = await api<ClaimInfo>(base.value);
  } catch (err) {
    if (isGone(err)) gone.value = true;
    else loadError.value = words(err);
    return;
  }
  const code = route.query.code;
  if (typeof code === 'string' && code && !proof.value) await confirmCode(code);
});

const domain = computed(() => info.value?.domain ?? '');
const days = computed(() => info.value?.historyDays ?? 0);
const more = computed(() => Math.max(0, (info.value?.freeMonitors ?? 1) - 1));
const link =
  'text-13 text-link underline hover:text-primary-hover max-lg:inline-flex max-lg:min-h-11 max-lg:items-center';
</script>

<template>
  <main class="min-h-screen bg-bg px-[clamp(12px,3vw,24px)] pb-12 text-text" data-testid="claim">
    <div class="mx-auto flex max-w-[980px] flex-col gap-[22px] pt-7">
      <div class="flex items-center gap-3">
        <img :src="logoUrl" alt="" class="size-[30px]" />
        <span class="text-16 font-bold">{{ $t('app.name') }}</span>
      </div>

      <p v-if="stage === 'loading' && !loadError" role="status" class="text-14 text-text-muted">
        {{ $t('claim.loading') }}
      </p>
      <FormAlert v-else-if="stage === 'loading'">{{ loadError }}</FormAlert>

      <!-- A wrong or ended link: the same for every reason. -->
      <section
        v-else-if="stage === 'gone'"
        class="max-w-[560px] rounded-card border border-border bg-surface-1 p-6"
        data-testid="claim-gone"
      >
        <h1 class="text-20 font-semibold">{{ $t('claim.gone.title') }}</h1>
        <p class="mt-1.5 text-14 text-text-muted">{{ $t('claim.gone.intro') }}</p>
        <RouterLink to="/" :class="['mt-4 inline-block', link]">{{
          $t('claim.gone.home')
        }}</RouterLink>
      </section>

      <section
        v-else-if="stage === 'stopped'"
        class="max-w-[560px] rounded-card border border-border bg-surface-1 p-6"
        role="status"
        data-testid="claim-stopped"
      >
        <h1 class="text-20 font-semibold">{{ $t('claim.stop.doneTitle') }}</h1>
        <p class="mt-1.5 text-14 text-text-muted">
          {{ $t('claim.stop.doneIntro', { domain }) }}
        </p>
      </section>

      <section
        v-else-if="stage === 'stop'"
        class="flex max-w-[560px] flex-col gap-4 rounded-card border border-border bg-surface-1 p-6"
        data-testid="claim-stop"
      >
        <h1 class="text-20 font-semibold">{{ $t('claim.stop.title', { domain }) }}</h1>
        <p class="text-14 text-text-muted">{{ $t('claim.stop.intro', { domain }) }}</p>
        <FormAlert v-if="stopError">{{ stopError }}</FormAlert>
        <div class="flex flex-wrap gap-3">
          <BaseButton
            variant="danger"
            :loading="stopping"
            data-testid="claim-stop-submit"
            @click="stop"
          >
            {{ $t('claim.stop.submit') }}
          </BaseButton>
          <RouterLink
            :to="notStopTo"
            class="inline-flex min-h-10 items-center rounded-control border border-border px-4 text-14 font-semibold hover:bg-surface-2"
            >{{ $t('claim.stop.back') }}</RouterLink
          >
        </div>
      </section>

      <template v-else>
        <div>
          <h1 class="text-26 font-bold tracking-tight">
            {{ stage === 'done' ? $t('claim.done.title') : $t('claim.heading', { domain }) }}
          </h1>
          <p v-if="stage !== 'done'" class="pt-1 text-16 text-text-muted">
            {{ $t('claim.intro') }}
          </p>
        </div>

        <ol class="flex flex-wrap gap-x-5 gap-y-2.5" :aria-label="$t('claim.steps.label')">
          <li
            v-for="(s, i) in STEPS"
            :key="s"
            class="flex flex-[1_1_160px] items-center gap-2.5"
            :aria-current="step === i + 1 ? 'step' : undefined"
          >
            <span
              aria-hidden="true"
              :class="[
                'flex size-[26px] flex-none items-center justify-center rounded-full font-mono text-12 font-semibold',
                step >= i + 1 ? 'bg-ok text-bg' : 'border border-border text-text-muted',
              ]"
            >
              <Check v-if="step > i + 1" class="size-3.5" />
              <template v-else>{{ i + 1 }}</template>
            </span>
            <span :class="['text-14', step >= i + 1 ? 'font-semibold' : 'text-text-muted']">
              {{ $t(`claim.steps.${s}`) }}
              <span v-if="step > i + 1" class="sr-only">({{ $t('claim.steps.done') }})</span>
            </span>
          </li>
        </ol>

        <div class="flex flex-wrap items-start gap-[22px]">
          <section
            class="flex min-w-0 flex-[2_1_520px] flex-col gap-4 rounded-card border border-border bg-surface-1 px-6 py-[22px] max-sm:px-4"
          >
            <!-- Step 1: prove the domain. -->
            <template v-if="stage === 'prove'">
              <div
                role="tablist"
                :aria-label="$t('claim.tabs.label')"
                class="flex gap-0.5 rounded-control bg-surface-2 p-0.5"
              >
                <button
                  v-for="tb in TABS"
                  :id="`claim-tab-${tb}`"
                  :key="tb"
                  type="button"
                  role="tab"
                  :aria-selected="tab === tb"
                  aria-controls="claim-panel"
                  :tabindex="tab === tb ? 0 : -1"
                  :class="[
                    'flex min-h-11 flex-1 items-center justify-center rounded-control px-2 text-14 font-medium',
                    tab === tb ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
                  ]"
                  :data-testid="`claim-tab-${tb}`"
                  @click="tab = tb"
                  @keydown="onTabKey"
                >
                  {{ $t(`claim.tabs.${tb}`) }}
                </button>
              </div>

              <div
                id="claim-panel"
                role="tabpanel"
                :aria-labelledby="`claim-tab-${tab}`"
                class="flex flex-col gap-4"
              >
                <template v-if="tab === 'dns'">
                  <p class="text-14 text-text-muted">{{ $t('claim.dns.intro') }}</p>
                  <dl>
                    <div class="flex flex-wrap items-center gap-3 border-t border-border py-2.5">
                      <dt class="flex-[0_0_70px] text-12 text-text-muted">
                        {{ $t('claim.dns.type') }}
                      </dt>
                      <dd class="flex-[1_1_260px] font-mono text-13">TXT</dd>
                    </div>
                    <div class="flex flex-wrap items-center gap-3 border-t border-border py-2.5">
                      <dt class="flex-[0_0_70px] text-12 text-text-muted">
                        {{ $t('claim.dns.name') }}
                      </dt>
                      <dd
                        class="min-w-0 flex-[1_1_260px] font-mono text-13 break-all"
                        data-testid="claim-txt-name"
                      >
                        {{ info?.txtName }}
                      </dd>
                      <BaseButton
                        variant="secondary"
                        :aria-label="$t('claim.dns.copyName')"
                        @click="nameCopy.copy(info?.txtName ?? '')"
                      >
                        <Copy class="size-3.5" aria-hidden="true" />
                        <span aria-live="polite">{{
                          $t(nameCopy.state.value === 'copied' ? 'common.copied' : 'common.copy')
                        }}</span>
                      </BaseButton>
                    </div>
                    <div class="flex flex-wrap items-center gap-3 border-t border-border py-2.5">
                      <dt class="flex-[0_0_70px] text-12 text-text-muted">
                        {{ $t('claim.dns.value') }}
                      </dt>
                      <dd
                        class="min-w-0 flex-[1_1_260px] font-mono text-13 break-all"
                        data-testid="claim-txt-value"
                      >
                        {{ info?.txtValue }}
                      </dd>
                      <BaseButton
                        variant="secondary"
                        :aria-label="$t('claim.dns.copyValue')"
                        @click="valueCopy.copy(info?.txtValue ?? '')"
                      >
                        <Copy class="size-3.5" aria-hidden="true" />
                        <span aria-live="polite">{{
                          $t(valueCopy.state.value === 'copied' ? 'common.copied' : 'common.copy')
                        }}</span>
                      </BaseButton>
                    </div>
                  </dl>
                  <div class="flex flex-wrap items-center gap-3">
                    <BaseButton :loading="checking" data-testid="claim-check" @click="checkDns">
                      {{ $t('claim.dns.check') }}
                    </BaseButton>
                    <span
                      role="status"
                      class="inline-flex items-center gap-2 text-13 text-warning-text"
                      data-testid="claim-dns-status"
                    >
                      <template v-if="checking">
                        <span class="text-text-muted">{{ $t('claim.dns.checking') }}</span>
                      </template>
                      <template v-else-if="dns && !dns.found">
                        <span
                          aria-hidden="true"
                          class="size-[7px] flex-none rounded-full bg-warning"
                        />
                        {{
                          dns.why === 'other'
                            ? $t('claim.dns.other', { ago })
                            : dns.why === 'no-answer'
                              ? $t('claim.dns.noAnswer')
                              : $t('claim.dns.missing', { ago })
                        }}
                      </template>
                    </span>
                  </div>
                  <FormAlert v-if="dnsError">{{ dnsError }}</FormAlert>
                  <p class="border-t border-border pt-3.5 text-13 text-text-muted">
                    {{ $t('claim.dns.noAccess', { domain }) }}
                  </p>
                </template>

                <template v-else>
                  <p class="text-14 text-text-muted">{{ $t('claim.email.intro', { domain }) }}</p>
                  <p v-if="confirming" role="status" class="text-14 text-text-muted">
                    {{ $t('claim.email.confirming') }}
                  </p>
                  <template v-else-if="sentTo">
                    <FormAlert tone="ok" data-testid="claim-email-sent">
                      {{ $t('claim.email.sent', { email: sentTo }) }}
                    </FormAlert>
                    <button type="button" :class="['self-start', link]" @click="anotherAddress">
                      {{ $t('claim.email.again') }}
                    </button>
                  </template>
                  <form
                    v-else
                    class="flex flex-col gap-3"
                    novalidate
                    data-testid="claim-email"
                    @submit.prevent="sendEmail"
                  >
                    <TextField
                      v-model="email"
                      type="email"
                      autocomplete="email"
                      technical
                      required
                      :label="$t('claim.email.label', { domain })"
                      :error="emailError || undefined"
                    />
                    <BaseButton type="submit" class="self-start" :loading="sending">
                      {{ $t('claim.email.send') }}
                    </BaseButton>
                  </form>
                  <FormAlert v-if="emailError && (sentTo || confirming)">{{
                    emailError
                  }}</FormAlert>
                  <button
                    type="button"
                    :class="['self-start border-t border-border pt-3.5 text-left', link]"
                    @click="tab = 'dns'"
                  >
                    {{ $t('claim.email.useDns') }}
                  </button>
                </template>
              </div>
            </template>

            <!-- Step 2: an account. -->
            <template v-else-if="stage === 'account'">
              <FormAlert tone="ok">{{ $t('claim.proven', { domain }) }}</FormAlert>
              <p class="text-14 text-text-muted">{{ $t('claim.account.intro') }}</p>
              <div class="flex flex-wrap gap-3">
                <RouterLink
                  :to="signupTo"
                  class="inline-flex min-h-11 items-center rounded-control bg-primary px-4 text-14 font-semibold text-on-primary hover:bg-primary-hover"
                  data-testid="claim-signup"
                  >{{ $t('claim.account.signup') }}</RouterLink
                >
                <RouterLink
                  :to="signinTo"
                  class="inline-flex min-h-11 items-center rounded-control border border-border px-4 text-14 font-semibold hover:bg-surface-2"
                  data-testid="claim-signin"
                  >{{ $t('claim.account.signin') }}</RouterLink
                >
              </div>
            </template>

            <!-- Step 3: make it yours. -->
            <template v-else-if="stage === 'complete'">
              <FormAlert tone="ok">{{ $t('claim.proven', { domain }) }}</FormAlert>
              <p class="text-14">{{ $t('claim.complete.intro', { domain, org: orgName }) }}</p>
              <p class="text-13 text-text-muted">
                {{ $t('claim.complete.as', { email: myEmail }) }}
              </p>
              <FormAlert v-if="!canClaim" tone="info">
                {{ $t('claim.complete.viewer', { org: orgName }) }}
              </FormAlert>
              <template v-if="needsVerify">
                <FormAlert tone="info">{{ $t('claim.complete.verify') }}</FormAlert>
                <VerifyCode compact @verified="verified" />
                <ResendVerification compact class="items-start" />
              </template>
              <FormAlert v-if="claimError">{{ claimError }}</FormAlert>
              <RouterLink v-if="atLimit" to="/uptime" :class="['self-start', link]">
                {{ $t('claim.complete.openUptime') }}
              </RouterLink>
              <BaseButton
                class="self-start"
                :disabled="!canClaim"
                :loading="claiming"
                data-testid="claim-complete"
                @click="complete"
              >
                {{ $t('claim.complete.submit') }}
              </BaseButton>
            </template>

            <!-- Done. -->
            <template v-else-if="stage === 'done' && done">
              <div class="flex flex-col gap-3" role="status" data-testid="claim-done">
                <p class="text-14">{{ $t('claim.done.intro', { domain, org: orgName }) }}</p>
                <p class="text-14">{{ pageWords }}</p>
                <p class="text-13 text-text-muted">
                  {{
                    alertsTo
                      ? $t('claim.done.alerts', { email: alertsTo })
                      : $t('claim.done.noAlerts')
                  }}
                </p>
              </div>
              <div class="flex flex-wrap gap-3">
                <RouterLink
                  :to="{ name: 'uptime-status-page', query: { scope: 'all' } }"
                  class="inline-flex min-h-11 items-center rounded-control bg-primary px-4 text-14 font-semibold text-on-primary hover:bg-primary-hover"
                  >{{ $t('claim.done.openPage') }}</RouterLink
                >
                <RouterLink
                  :to="{
                    name: 'uptime-monitor',
                    params: { id: done.monitorId },
                    query: { scope: 'all' },
                  }"
                  class="inline-flex min-h-11 items-center rounded-control border border-border px-4 text-14 font-semibold hover:bg-surface-2"
                  >{{ $t('claim.done.openMonitor') }}</RouterLink
                >
              </div>
            </template>
          </section>

          <aside
            v-if="stage !== 'done'"
            class="flex flex-[1_1_280px] flex-col gap-3.5 rounded-card border border-border bg-bg p-5"
            :aria-label="$t('claim.aside.title')"
          >
            <h2 class="font-mono text-11 tracking-[0.12em] text-text-muted uppercase">
              {{ $t('claim.aside.title') }}
            </h2>
            <ul class="flex flex-col gap-3.5">
              <li
                v-for="(line, i) in [
                  $t('claim.aside.monitor', { domain, n: days }, days > 1 ? 2 : days),
                  $t('claim.aside.page'),
                  $t('claim.aside.alerts'),
                  $t('claim.aside.more', { n: more }, more),
                ]"
                :key="i"
                class="flex items-start gap-2.5 text-14"
              >
                <Check class="mt-0.5 size-4 flex-none text-ok" aria-hidden="true" />
                <span>{{ line }}</span>
              </li>
            </ul>
            <p class="border-t border-border pt-3 text-13 text-text-muted">
              {{ $t('claim.aside.free') }}
            </p>
            <RouterLink
              :to="stopTo"
              class="text-13 text-text-muted underline hover:text-text max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
              data-testid="claim-stop-link"
            >
              {{ $t('claim.aside.stop') }}
            </RouterLink>
          </aside>
        </div>
      </template>
    </div>
  </main>
</template>
