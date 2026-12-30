<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import TwoFactorSetup from '@/components/cloud/TwoFactorSetup.vue';
import AuthCard from '@/layouts/AuthCard.vue';
import { appPath } from '@/lib/pro-step';
import { useAuthStore } from '@/stores/auth';

// "Set up 2FA first" (ADR-175): an Owner of an org that pays (entitlements from billing)
// must turn on 2FA before anything else. Turning it on rotates the session; the app then
// opens the page that was asked for. Coming from Stripe with the payment made (ADR-363), it says
// first that Pro is on.
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const onward = computed(() => appPath(route.query.redirect) ?? '/');
const paid = computed(
  () => new URLSearchParams(onward.value.split('?')[1]).get('checkout') === 'done',
);

async function done() {
  await auth.loadAccount();
  await router.replace(onward.value);
}
async function signOut() {
  await auth.logout();
  await router.replace({ name: 'login' });
}
</script>

<template>
  <AuthCard
    :title="paid ? $t('cloud.gate.proTitle') : $t('cloud.gate.mfaTitle')"
    :intro="paid ? $t('cloud.gate.proIntro') : $t('cloud.gate.mfaIntro')"
    wide
  >
    <div class="flex flex-col gap-4" data-testid="mfa-gate">
      <TwoFactorSetup @done="done" />
      <button
        type="button"
        class="self-center text-13 text-text-muted hover:text-text max-lg:min-h-11"
        @click="signOut"
      >
        {{ $t('account.signOut') }}
      </button>
    </div>
  </AuthCard>
</template>
