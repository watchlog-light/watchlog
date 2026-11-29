<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { api, ApiError } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import { useLoader } from '@/composables/useLoader';
import { useAuthStore } from '@/stores/auth';

// Settings → General: the org's client addresses for Nginx monitoring (ADR-251). The busiest
// addresses as they are by default, only their networks, or none; kept 24 hours. It's the
// org's own choice, so Owners and Admins change it in Cloud too; everyone else sees it.
type Choice = 'on' | 'shorten' | 'off';
const OPTIONS: Choice[] = ['on', 'shorten', 'off'];
interface Privacy {
  nginxClientAddresses: Choice;
}

const { t } = useI18n();
const route = useRoute();
const auth = useAuthStore();
const canManage = auth.canManage;
const choice = ref<Choice>('on');
const section = ref<HTMLElement>();
const page = useLoader(async () => {
  const s = await api<Privacy>('/settings/privacy');
  choice.value = s.nginxClientAddresses;
  return s;
});
const saving = ref(false);
const saved = ref(false);
const error = ref<string>();

async function save() {
  saving.value = true;
  saved.value = false;
  error.value = undefined;
  try {
    const s = await api<Privacy>('/settings/privacy', {
      method: 'PUT',
      body: { nginxClientAddresses: choice.value },
    });
    choice.value = s.nginxClientAddresses;
    page.data.value = s;
    saved.value = true;
  } catch (err) {
    error.value =
      err instanceof ApiError && err.problem?.detail
        ? err.problem.detail
        : t('settings.privacy.failed');
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  await page.load();
  // A link to /settings#privacy lands here once the section has its height.
  if (route.hash === '#privacy') {
    await nextTick();
    section.value?.scrollIntoView?.({ block: 'start' });
  }
});
</script>

<template>
  <section
    id="privacy"
    ref="section"
    class="flex max-w-3xl scroll-mt-4 flex-col gap-4"
    data-testid="privacy-settings"
  >
    <ErrorState
      v-if="page.error.value"
      :message="$t('settings.privacy.loadFailed')"
      :retrying="page.loading.value"
      @retry="page.load"
    />
    <div v-if="page.skeleton.value" class="rounded-card border border-border bg-surface-1 p-5">
      <Skeleton class="w-40 text-14" />
      <Skeleton shape="rect" class="mt-3 h-9 w-full" />
    </div>
    <form
      v-else-if="page.loaded.value"
      class="flex flex-col gap-4 rounded-card border border-border bg-surface-1 p-5"
      novalidate
      @submit.prevent="save"
    >
      <h2 class="text-16 font-semibold text-text">{{ $t('settings.privacy.title') }}</h2>
      <fieldset v-if="canManage" class="flex flex-col gap-2">
        <legend class="sr-only">{{ $t('settings.privacy.title') }}</legend>
        <label
          v-for="o in OPTIONS"
          :key="o"
          class="flex min-h-9 items-start gap-2 text-13 text-text max-lg:min-h-11"
        >
          <input
            v-model="choice"
            type="radio"
            name="nginx-client-addresses"
            :value="o"
            class="mt-0.5 accent-primary"
            :data-testid="`privacy-nginx-${o}`"
          />
          <span class="flex flex-col">
            <span class="font-medium">{{ $t(`settings.privacy.options.${o}.label`) }}</span>
            <span class="text-text-muted">{{ $t(`settings.privacy.options.${o}.help`) }}</span>
          </span>
        </label>
      </fieldset>
      <div v-else class="flex flex-col text-13" data-testid="privacy-readonly">
        <span class="font-medium text-text">{{
          $t(`settings.privacy.options.${choice}.label`)
        }}</span>
        <span class="text-text-muted">{{ $t(`settings.privacy.options.${choice}.help`) }}</span>
      </div>
      <p class="text-13 text-text-muted">{{ $t('settings.privacy.note') }}</p>
      <p v-if="error" class="text-13 text-critical-text" role="alert">{{ error }}</p>
      <div v-if="canManage" class="flex flex-wrap items-center gap-2">
        <BaseButton type="submit" :loading="saving" data-testid="save-privacy">
          {{ $t('common.save') }}
        </BaseButton>
        <span v-if="saved" class="text-13 text-text-muted" role="status">{{
          $t('settings.saved')
        }}</span>
      </div>
    </form>
  </section>
</template>
