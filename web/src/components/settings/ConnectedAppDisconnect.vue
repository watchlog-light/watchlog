<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { ConnectedApp } from '@watchlog/api-types';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import ModalDialog from '@/components/ui/ModalDialog.vue';
import { useNarrow } from '@/composables/useNarrow';

// Disconnecting ends the app's access at once (its tokens go); it can be connected again.
const props = defineProps<{ app: ConnectedApp | null }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ disconnected: [] }>();
const { t } = useI18n();
const narrow = useNarrow();
const busy = ref(false);
const error = ref<string>();
watch(open, () => (error.value = undefined));

async function disconnect() {
  if (!props.app) return;
  busy.value = true;
  error.value = undefined;
  try {
    await api<void>(`/oauth/grants/${props.app.id}`, { method: 'DELETE' });
    open.value = false;
    emit('disconnected');
  } catch {
    error.value = t('connectedApps.disconnect.failed');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ModalDialog
    v-model:open="open"
    :title="app ? t('connectedApps.disconnect.title', { name: app.name }) : ''"
    :description="
      app ? t('connectedApps.disconnect.text', { name: app.name, org: app.orgName }) : ''
    "
  >
    <template v-if="app">
      <p v-if="error" class="text-13 text-critical-text" role="alert">{{ error }}</p>
      <div :class="narrow ? 'grid grid-cols-2 gap-2' : 'flex justify-end gap-2'">
        <BaseButton variant="secondary" @click="open = false">{{ $t('common.cancel') }}</BaseButton>
        <BaseButton
          variant="danger"
          :loading="busy"
          data-testid="connected-app-disconnect-confirm"
          @click="disconnect"
        >
          {{ $t('connectedApps.disconnect.confirm') }}
        </BaseButton>
      </div>
    </template>
  </ModalDialog>
</template>
