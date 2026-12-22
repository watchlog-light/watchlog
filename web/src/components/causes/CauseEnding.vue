<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Causes } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { markerLabel } from '@/composables/useChangeMarkers';
import { sceneOf, type Ending } from '@/lib/cause-scene';
import { formatWhen } from '@/lib/format';
import { placeName } from '@/lib/remedy';

// How a resolved alert with a scene ended (ADR-328): the last recorded change to where it
// started between firing and ending, or that there was none, and how often that happened.
// WatchLog saw one before the other; it never says that the change fixed it.
const props = defineProps<{ answer: Causes; ending: Ending }>();
const { t } = useI18n();
const name = computed(() => {
  const s = sceneOf(props.answer);
  return s?.root ? placeName(s.root) : '';
});
const last = computed(() => props.ending.changes?.[0] ?? null);
const more = computed(() => (props.ending.changes?.length ?? 0) - 1);
</script>

<template>
  <section
    v-if="ending.changes || ending.againAt"
    class="rounded-inner bg-bg px-5 py-5 text-14 text-text-muted"
    data-testid="cause-ending"
  >
    <template v-if="last">
      <h3 class="text-15 font-semibold text-text">{{ $t('causes.ending.changed') }}</h3>
      <p class="mt-2 break-words text-text" data-testid="ending-change">
        <span class="font-mono text-12 text-text-muted tabular">{{ formatWhen(last.ts) }}</span>
        {{ markerLabel(last, (k, v) => t(k, { ...v })) }}
      </p>
      <p v-if="more > 0" class="mt-1 text-13">
        {{ $t('causes.ending.more', { n: more }, more) }}
      </p>
      <p class="mt-2 text-13">{{ $t('causes.ending.notProof') }}</p>
    </template>
    <template v-else-if="ending.changes">
      <h3 class="text-15 font-semibold break-words text-text">
        {{ $t('causes.ending.unchanged', { name }) }}
      </h3>
      <p v-if="ending.unchanged" class="mt-1.5 text-13" data-testid="ending-before">
        {{
          $t(
            ending.atLeast ? 'causes.ending.beforeAtLeast' : 'causes.ending.before',
            { n: ending.unchanged },
            ending.unchanged,
          )
        }}
      </p>
    </template>
    <p v-if="ending.againAt" class="mt-1.5 text-13" data-testid="ending-again">
      {{ $t('causes.ending.again', { time: formatWhen(ending.againAt) }) }}
    </p>
  </section>
</template>
