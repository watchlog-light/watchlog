<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { EgressExpectation, EgressExpectations } from '@watchlog/api-types';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '@/api/client';
import type { CardSize } from '@/composables/useCardSize';
import { useLoader } from '@/composables/useLoader';
import { sourceName } from '@/lib/egress';
import { dayOf, type Speaker } from '@/lib/egressMap';
import { useAuthStore } from '@/stores/auth';
import { useToastStore } from '@/stores/toast';

// "Marked as yours" under the list (ADR-186, ADR-370): every mark, what is his and what is shut on
// purpose, who made it and how much it covers now, with Remove; and a pattern for every source,
// which covers addresses not seen yet. Owners and Admins change it; everyone reads it.
const props = defineProps<{ clusterId: string; s: Speaker; size: CardSize }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const auth = useAuthStore();
const toast = useToastStore();

const list = useLoader(() =>
  api<EgressExpectations>(`/egress/expected?cluster=${encodeURIComponent(props.clusterId)}`),
);
onMounted(list.load);
watch(
  () => [props.clusterId, props.s.now],
  () => void list.load(),
);
const items = computed(() => list.data.value?.items ?? []);

const pattern = ref('');
const port = ref('');
const error = ref('');
const busy = ref(false);
const removing = ref<string | null>(null);

async function add() {
  error.value = '';
  const p = port.value.trim();
  if (p && !(/^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 65535)) {
    error.value = t('egress.marks.badPort');
    return;
  }
  busy.value = true;
  try {
    await api('/egress/expected', {
      method: 'POST',
      body: { cluster: props.clusterId, pattern: pattern.value, ...(p ? { port: Number(p) } : {}) },
    });
    pattern.value = '';
    port.value = '';
    await list.load();
    emit('changed');
  } catch (err) {
    error.value =
      err instanceof ApiError && (err.status === 400 || err.status === 409)
        ? t('egress.expected.refused', { reason: err.message })
        : t('egress.expected.failed');
  } finally {
    busy.value = false;
  }
}

async function remove(e: EgressExpectation) {
  removing.value = e.id;
  try {
    await api(`/egress/expected/${e.id}`, { method: 'DELETE' });
    await list.load();
    emit('changed');
  } catch {
    toast.show(t('egress.expected.failed'), 'warning');
  } finally {
    removing.value = null;
  }
}

const forText = (e: EgressExpectation) =>
  e.source ? sourceName(e.source) : t(`egress.marks.every.${props.s.side}`);
const byText = (e: EgressExpectation) => {
  const day = dayOf(e.createdAt, props.s);
  return e.createdBy ? t('egress.marks.by', { by: e.createdBy, day }) : day;
};
</script>

<template>
  <section class="marks" aria-labelledby="egress-marks" :data-size="size" data-testid="marks">
    <h3 id="egress-marks" class="title">
      {{ $t('egress.marks.title') }}
      <span v-if="list.data.value" data-testid="marks-count">{{ items.length }}</span>
    </h3>
    <p v-if="list.error.value && !list.data.value" class="quiet" role="status">
      {{ $t('egress.marks.error') }}
      <button type="button" class="act" @click="list.load">{{ $t('common.retry') }}</button>
    </p>
    <template v-else-if="list.data.value">
      <ul v-if="items.length">
        <li v-for="e in items" :key="e.id" data-testid="mark">
          <div class="what">
            <span class="address"
              >{{ e.pattern }}<template v-if="e.port">:{{ e.port }}</template></span
            >
            <span class="quiet"
              ><template v-if="e.kind === 'shut'">{{ $t('egress.marks.shut') }} · </template
              >{{ forText(e) }} ·
              <template v-if="!e.port">{{ $t('egress.marks.anyPort') }} · </template
              >{{ $t('egress.marks.covers', { n: e.matches }, e.matches) }} · {{ byText(e) }}</span
            >
          </div>
          <button
            v-if="auth.canManage"
            type="button"
            class="act"
            :disabled="removing === e.id"
            :aria-label="$t('egress.marks.removeOne', { pattern: e.pattern })"
            data-testid="mark-remove"
            @click="remove(e)"
          >
            {{ $t('egress.marks.remove') }}
          </button>
        </li>
      </ul>
      <p v-else class="quiet" data-testid="marks-empty">{{ $t('egress.marks.empty') }}</p>
      <form v-if="auth.canManage" data-testid="marks-add" @submit.prevent="add">
        <label class="grow">
          <span>{{ $t(`egress.marks.add.${s.side}`) }}</span>
          <input
            v-model="pattern"
            required
            maxlength="253"
            autocomplete="off"
            spellcheck="false"
            :placeholder="$t('egress.marks.placeholder')"
            data-testid="marks-pattern"
          />
        </label>
        <label class="port">
          <span>{{ $t('egress.marks.port') }}</span>
          <input
            v-model="port"
            inputmode="numeric"
            maxlength="5"
            autocomplete="off"
            :placeholder="$t('egress.marks.anyPort')"
            data-testid="marks-port"
          />
        </label>
        <button type="submit" class="add" :disabled="busy" data-testid="marks-submit">
          {{ $t('egress.marks.save') }}
        </button>
        <p v-if="error" class="error" role="alert" data-testid="marks-error">{{ error }}</p>
      </form>
    </template>
  </section>
</template>

<style scoped>
.marks {
  margin-top: 22px;
}
.title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  font-size: 16px;
  font-weight: 650;
}
.title span {
  font-weight: 500;
  color: var(--page-muted);
}
li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 50px;
  padding: 8px 0;
  border-top: 1px solid var(--page-hairline);
}
.what {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.address {
  font-family: var(--font-mono);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.quiet {
  font-size: 13px;
  color: var(--page-muted);
  overflow-wrap: anywhere;
}
.act {
  flex: none;
  min-height: 44px;
  padding: 0 10px;
  border-radius: 999px;
  font-weight: 600;
  color: var(--page-body);
}
.act:hover {
  color: var(--page-text);
}
form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--page-hairline);
}
p + form {
  margin-top: 14px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--page-muted);
}
.grow {
  flex: 1 1 260px;
}
.port {
  flex: 0 0 120px;
}
input {
  width: 100%;
  height: 44px;
  padding: 0 16px;
  border-radius: 999px;
  background: var(--page-raised);
  font-size: 14px;
  color: var(--page-text);
}
input::placeholder {
  color: var(--page-muted);
}
.add {
  min-height: 44px;
  padding: 0 20px;
  border-radius: 999px;
  background: var(--page-pill);
  font-weight: 650;
}
.add:hover {
  background: var(--page-secondary-hover);
}
[data-size='narrow'] input {
  font-size: 16px;
}
button:disabled {
  opacity: 0.6;
}
.error {
  flex-basis: 100%;
  color: var(--page-red-text);
}
button:focus-visible,
input:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
</style>
