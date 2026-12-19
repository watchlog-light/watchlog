<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import { computed, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { api, hasProblemType, ProblemType } from '@/api/client';
import { funnel } from '@/api/cloud';
import ResendVerification from '@/components/cloud/ResendVerification.vue';
import VerifyCode from '@/components/cloud/VerifyCode.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { useProOffer } from '@/composables/useProOffer';
import { problemText } from '@/composables/useUptimeTrial';
import { emailChannelFor } from '@/lib/email-channel';
import type { Monitor } from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useStartStore } from '@/stores/start';
import { useUptimeStore } from '@/stores/uptime';

// "A website or an API" (ADR-311, designs 1 and 3): an address and "Check it now". It makes the
// first monitor with the plan's defaults (HTTPS, the plan's shortest interval, from WatchLog
// Cloud, email alerts to the account's address) and opens the first result. Only where Uptime
// runs: the pages leave it out elsewhere, so no Uptime route is ever called there. An unverified
// address asks for the emailed code in place, keeping what was typed.
const props = defineProps<{
  /** The Get started row: the field and the button side by side. */
  inline?: boolean;
  /** Records "website" as the start picked (the welcome page). */
  pick?: boolean;
}>();
const { t } = useI18n();
const auth = useAuthStore();
const start = useStartStore();
const uptime = useUptimeStore();
const router = useRouter();
const offer = useProOffer();
const id = useId();

const address = ref('');
const target = computed(() => {
  const v = address.value.trim();
  return !v || /^https?:\/\//i.test(v) ? v : `https://${v}`;
});
const error = ref<string>();
const busy = ref(false);
const needsCode = ref(false);

async function intervalS(): Promise<number> {
  try {
    const l = await uptime.ensure();
    return l.limits ? Math.max(60, l.limits.minIntervalS) : 60;
  } catch {
    return 300;
  }
}

async function check() {
  error.value = undefined;
  if (!target.value || !URL.canParse(target.value)) {
    error.value = t('onboarding.website.invalid');
    return;
  }
  if (props.pick) funnel('start_picked', { start: 'website' });
  if (auth.account && !auth.account.emailVerified) {
    needsCode.value = true;
    return;
  }
  busy.value = true;
  try {
    const channelId = await emailChannelFor(
      auth.account?.email ?? auth.user?.email,
      t('channels.types.email'),
    );
    const m = await api<Monitor>('/uptime/monitors', {
      method: 'POST',
      body: {
        kind: 'http',
        target: target.value,
        intervalS: await intervalS(),
        downAfter: 2,
        checker: { kind: 'cloud' },
        channelIds: channelId ? [channelId] : [],
      },
    });
    needsCode.value = false;
    uptime.reset();
    start.stale();
    await router.push({ name: 'welcome-result', query: { monitor: m.id } });
  } catch (err) {
    if (hasProblemType(err, ProblemType.emailUnverified)) needsCode.value = true;
    else error.value = (await offer.limitMessageFresh(err)) ?? problemText(err);
  } finally {
    busy.value = false;
  }
}
async function verified() {
  needsCode.value = false;
  await check();
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <form
      :class="inline ? 'flex gap-3 max-sm:flex-col' : 'flex flex-col gap-3'"
      novalidate
      data-testid="website-check"
      @submit.prevent="check"
    >
      <label :for="id" class="sr-only">{{ $t('onboarding.website.label') }}</label>
      <input
        :id="id"
        v-model="address"
        type="url"
        inputmode="url"
        autocomplete="url"
        maxlength="2048"
        spellcheck="false"
        placeholder="https://"
        :aria-invalid="!!error"
        :aria-describedby="error ? `${id}-error` : undefined"
        :class="inline ? 'w-full min-w-0 sm:flex-1' : 'w-full'"
        class="h-11 rounded-control border border-border-strong bg-bg px-3 font-mono text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none"
        data-testid="website-input"
      />
      <BaseButton
        type="submit"
        :loading="busy"
        :block="!inline"
        class="h-11"
        data-testid="website-start"
      >
        {{ $t('activation.website.check') }}
        <ArrowRight v-if="!inline" class="size-4" aria-hidden="true" />
      </BaseButton>
    </form>
    <p
      v-if="error"
      :id="`${id}-error`"
      class="text-13 text-critical-text"
      role="alert"
      data-testid="website-error"
    >
      {{ error }}
    </p>
    <section
      v-if="needsCode"
      class="flex flex-col gap-3 rounded-control border border-border bg-surface-2 p-4"
      data-testid="website-verify"
    >
      <h3 class="text-14 font-semibold">{{ $t('onboarding.website.verifyTitle') }}</h3>
      <p class="text-13 text-text-muted">
        {{ $t('onboarding.website.verifyBody', { email: auth.account?.email ?? '' }) }}
      </p>
      <VerifyCode compact @verified="verified" />
      <ResendVerification compact class="items-start" />
    </section>
  </div>
</template>
