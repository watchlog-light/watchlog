<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Mail } from '@lucide/vue';
import { ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { cloudApi, type InstallKind } from '@/api/cloud';
import ResendVerification from '@/components/cloud/ResendVerification.vue';
import VerifyCode from '@/components/cloud/VerifyCode.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { useProOffer } from '@/composables/useProOffer';
import { problemText } from '@/composables/useUptimeTrial';
import { startInstall } from '@/lib/activation';
import { useAuthStore } from '@/stores/auth';
import { useStartStore } from '@/stores/start';

// "Not at a terminal right now?" (ADR-311, design 1b): the three steps by email, to the user or
// whoever has access, and "Remind me tomorrow". The email carries a link to the install page,
// never the command: the key inside it can read more than this one cluster's data (ADR-311).
const props = defineProps<{
  clusterId: string | null;
  /** Prefilled: the user's own address, or empty for a teammate's. */
  to: string;
  /** "Remind me tomorrow" too (only for the user's own install). */
  remind?: boolean;
  focus?: boolean;
  /** No cluster yet: the user picks the kind, and sending makes it first (the welcome email's
   *  "Email me the command", the first result's "Someone else runs it?"). */
  pickKind?: boolean;
}>();
const { t, locale } = useI18n();
const id = useId();
const auth = useAuthStore();
const start = useStartStore();
const offer = useProOffer();
const kind = ref<InstallKind>('server');
const made = ref<string | null>(null);
const needsCode = ref(false);
const address = ref(props.to);
watch(
  () => props.to,
  (v) => (address.value = v),
);
const sending = ref(false);
const sent = ref('');
const error = ref('');
const input = ref<HTMLInputElement>();
watch(
  () => props.focus,
  (f) => {
    if (f) setTimeout(() => input.value?.focus(), 0);
  },
  { immediate: true },
);

async function send() {
  error.value = '';
  sent.value = '';
  const to = address.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    error.value = t('activation.email.invalid');
    return;
  }
  sending.value = true;
  try {
    const cluster = props.clusterId ?? made.value ?? (await make());
    if (!cluster) return;
    await cloudApi.emailSteps(cluster, to);
    sent.value = t('activation.email.sent', { to });
  } catch (err) {
    error.value = problemText(err);
  } finally {
    sending.value = false;
  }
}

/** The cluster or fleet behind the email, made with a default name (ADR-311). */
async function make(): Promise<string | null> {
  if (auth.account && !auth.account.emailVerified) {
    needsCode.value = true;
    return null;
  }
  const s = await start.ensure();
  const r = await startInstall(kind.value, auth.user?.org.slug, s?.pending ?? []);
  if (r.ok) {
    made.value = r.shown.id;
    start.shown = r.shown;
    start.stale();
    return r.shown.id;
  }
  if (r.reason === 'verify') needsCode.value = true;
  else if (r.reason === 'limit') error.value = (await offer.limitMessageFresh(r.error)) ?? '';
  else error.value = t('activation.install.failed');
  return null;
}
async function verified() {
  needsCode.value = false;
  await send();
}

const reminding = ref(false);
const reminded = ref('');
async function remindMe() {
  if (!props.clusterId) return;
  error.value = '';
  reminding.value = true;
  try {
    const r = await cloudApi.remind(props.clusterId);
    reminded.value = t('activation.email.reminded', {
      at: new Intl.DateTimeFormat(locale.value, {
        weekday: 'long',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(r.dueAt)),
    });
  } catch (err) {
    error.value = problemText(err);
  } finally {
    reminding.value = false;
  }
}
</script>

<template>
  <form class="flex flex-col gap-3" novalidate data-testid="email-steps" @submit.prevent="send">
    <fieldset v-if="pickKind && !made" class="flex flex-col gap-2" data-testid="email-steps-kind">
      <legend class="mb-2 text-13 text-text-muted">{{ $t('activation.email.which') }}</legend>
      <div class="grid grid-cols-2 gap-2">
        <label
          v-for="k in ['kubernetes', 'server'] as const"
          :key="k"
          :class="[
            'flex min-h-11 cursor-pointer items-center justify-center rounded-control border px-3 text-center text-13 font-medium has-focus-visible:outline-2 has-focus-visible:outline-primary',
            kind === k
              ? 'border-primary-border bg-primary-soft text-text'
              : 'border-border text-text-muted hover:bg-surface-2',
          ]"
        >
          <input v-model="kind" type="radio" class="sr-only" :value="k" />
          {{ $t(`activation.kind.${k}`) }}
        </label>
      </div>
    </fieldset>
    <label :for="id" class="sr-only">{{ $t('activation.email.label') }}</label>
    <input
      :id="id"
      ref="input"
      v-model="address"
      type="email"
      autocomplete="email"
      maxlength="254"
      :placeholder="$t('activation.email.placeholder')"
      class="h-11 rounded-control border border-border-strong bg-bg px-3 text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none"
      data-testid="email-steps-to"
    />
    <BaseButton
      type="submit"
      variant="secondary"
      block
      class="h-11"
      :loading="sending"
      :disabled="!clusterId && !pickKind"
      data-testid="email-steps-send"
    >
      <Mail class="size-4" aria-hidden="true" />
      {{ $t('activation.email.send') }}
    </BaseButton>
    <p v-if="sent" class="text-13 text-ok-text" role="status" data-testid="email-steps-sent">
      {{ sent }}
    </p>
    <p v-if="error" class="text-13 text-critical-text" role="alert" data-testid="email-steps-error">
      {{ error }}
    </p>
    <section v-if="needsCode" class="flex flex-col gap-3" data-testid="email-steps-verify">
      <p class="text-13 text-text-muted">
        {{ $t('onboarding.website.verifyBody', { email: auth.account?.email ?? '' }) }}
      </p>
      <VerifyCode compact @verified="verified" />
      <ResendVerification compact class="items-start" />
    </section>
    <template v-if="remind">
      <p v-if="reminded" class="text-13 text-ok-text" role="status" data-testid="remind-done">
        {{ reminded }}
      </p>
      <button
        v-else
        type="button"
        class="min-h-11 self-center text-13 text-text-muted underline underline-offset-2 hover:text-text disabled:opacity-60"
        :disabled="!clusterId || reminding"
        data-testid="remind"
        @click="remindMe"
      >
        {{ $t('activation.email.remind') }}
      </button>
    </template>
  </form>
</template>
