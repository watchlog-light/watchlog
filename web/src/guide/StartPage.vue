<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { loadScenarios, setRun, useGuideWords } from './run';
import { scenarioOf } from './scenarios';
import { stepAddress } from './steps';

// /scenarios/<id> (and /demo?scenario=<id>, ADR-314): the scenario's newest occurrence, firing
// first, then its first step. One that hasn't happened in 7 days goes back to the picker, which
// says so in one line.
useGuideWords();
const route = useRoute();
const router = useRouter();

onMounted(async () => {
  const id = String(route.params.id ?? '');
  const def = scenarioOf(id);
  const found = def
    ? await loadScenarios()
        .then((d) => d.scenarios.find((s) => s.id === id)?.occurrence ?? null)
        .catch(() => null)
    : null;
  if (!def || !found) {
    await router.replace({ name: 'scenarios', query: { gone: id || undefined } });
    return;
  }
  const r = { id, step: 1 as const, o: found };
  setRun(r);
  await router.replace(stepAddress(r, null));
});
</script>

<template>
  <div class="flex min-h-dvh items-center justify-center bg-bg p-6" data-testid="guide-start-page">
    <p class="text-14 text-text-muted" role="status">{{ $t('guide.picker.loading') }}</p>
  </div>
</template>
