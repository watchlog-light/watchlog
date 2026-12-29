<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';

// A text whose words aren't broken at their hyphens: "shop-web-1" keeps its number, and a command
// its "-d". A word longer than `most` letters may still break. The text itself stays as it is, so
// a person who copies it by hand gets every letter and no other.
const props = defineProps<{ text: string; most: number }>();
const parts = computed(() => props.text.split(/(\s+)/));
</script>

<template>
  <template v-for="(part, i) in parts" :key="i"
    ><span v-if="part.length <= most && part.includes('-')" class="whitespace-nowrap">{{
      part
    }}</span
    ><template v-else>{{ part }}</template></template
  >
</template>
