<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Component } from 'vue';
import type { CardSize } from '@/composables/useCardSize';
import type { Plain } from '@/lib/security';

// A tab without a drawing of its own (SPEC §4.20, ADR-360): its icon on a large tile, and in large
// letters what is there. The slot holds the buttons of a finding when it is the only one.
defineProps<{ plain: Plain; icon: Component; size: CardSize }>();
</script>

<template>
  <div class="plain" :data-size="size" :data-mood="plain.mood" data-testid="scene-plain">
    <span aria-hidden="true" class="tile"
      ><component :is="icon" :size="62" :stroke-width="1.9"
    /></span>
    <div class="words">
      <h2 class="head" data-testid="scene-plain-head">{{ plain.head }}</h2>
      <p v-if="plain.say" class="say">{{ plain.say }}</p>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.plain {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 30px 60px;
  padding: 54px 48px 94px;
  animation: enter 0.25s ease-out;
}
.plain[data-size='middle'] {
  padding-bottom: 86px;
}
.plain[data-size='narrow'] {
  padding-bottom: 74px;
}
.tile {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 132px;
  height: 132px;
  border-radius: 40px;
  background: var(--page-raised);
  color: var(--page-muted);
}
.plain[data-mood='ok'] .tile {
  background: var(--sec-green-node);
  color: var(--page-green-text);
}
.plain[data-mood='warn'] .tile {
  background: var(--sec-amber-node);
  color: var(--page-amber-text);
}
.plain[data-mood='bad'] .tile {
  background: var(--sec-red-tile);
  color: var(--page-red-text);
}
.words {
  flex: 1 1 300px;
  min-width: 0;
}
.head {
  font-size: 28px;
  line-height: 1.5;
  font-weight: 730;
  letter-spacing: -0.03em;
  overflow-wrap: anywhere;
}
.say {
  margin-top: 6px;
  font-size: 17px;
  line-height: 1.5;
  color: var(--page-muted);
  overflow-wrap: anywhere;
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
  .plain {
    animation: none;
  }
}
</style>
