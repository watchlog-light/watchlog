<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecuritySide } from '@watchlog/security-words';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProOffer } from '@/composables/useProOffer';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import SeePro from './SeePro.vue';

// What Pro adds to an attack, said only to somebody who pressed "Replay the attack": while
// somebody is inside, nothing stands in the way of the steps. The price is the plans' own.
const props = defineProps<{ side: SecuritySide }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const auth = useAuthStore();
const plan = usePlanStore();
const { price, beta } = useProOffer();
onMounted(() => {
  if (auth.isCloud && !plan.info) void plan.load();
});
const cost = computed(() =>
  !auth.isCloud
    ? ''
    : beta.value
      ? t('security.pro.beta')
      : price.value
        ? t(`security.pro.price.${props.side}`, price.value)
        : '',
);
</script>

<template>
  <div
    class="drop mx-5 mb-4.5 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-[20px] bg-sec-green-node px-5.5 py-4.5 max-md:mx-2.5 max-md:px-4.5"
    data-testid="attack-offer"
  >
    <div class="min-w-0 flex-[1_1_380px]">
      <b class="block text-[18px] leading-snug font-bold tracking-[-0.015em] text-page-text">{{
        $t('security.pro.title')
      }}</b>
      <span class="text-16 leading-normal text-page-body">{{
        [$t('security.pro.body'), cost].filter(Boolean).join(' ')
      }}</span>
    </div>
    <SeePro />
    <button
      type="button"
      class="inline-flex min-h-11.5 items-center rounded-full px-3 text-[15px] font-semibold text-page-body hover:text-page-text hover:underline focus-visible:outline-3 focus-visible:outline-page-text"
      data-testid="attack-offer-close"
      @click="emit('close')"
    >
      {{ $t('security.pro.later') }}
    </button>
  </div>
</template>

<style scoped>
.drop {
  animation: enter 0.25s ease-out;
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drop {
    animation: none;
  }
}
</style>
