<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// "Show all N" under a list capped beside a chart (1.4.3): it expands the list in place, and
// "Show fewer" folds it back.
defineProps<{ total: number; open: boolean }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <button
    type="button"
    class="self-start text-13 font-medium text-primary hover:underline max-lg:min-h-11"
    :aria-expanded="open"
    data-testid="show-all"
    @click="$emit('toggle')"
  >
    {{ open ? $t('integrations.panel.showFewer') : $t('integrations.panel.showAll', { n: total }) }}
  </button>
</template>
