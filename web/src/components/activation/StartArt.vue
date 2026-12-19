<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// The small drawings on the welcome page's boxes and the first result's cards (ADR-311,
// design 1): a website answering, a cluster's nodes and pods, a server's services. Only
// decoration: hidden from screen readers, no motion.
defineProps<{ kind: 'website' | 'kubernetes' | 'server'; host?: string }>();
const BARS = [5, 7, 6, 9, 8, 6, 10, 7, 8, 6, 9, 7, 10, 8, 6, 9, 7, 8, 6, 10];
// Three nodes, their pods around them: one starting, one failing.
const NODES = [
  {
    x: 40,
    y: 34,
    r: 18,
    pods: [
      [-9, -6],
      [10, -12],
      [2, 12],
    ],
  },
  {
    x: 110,
    y: 34,
    r: 26,
    pods: [
      [-14, -10],
      [0, -22],
      [14, -12],
      [18, 8],
      [-2, 20],
      [-12, 14],
      [-22, 4],
    ],
  },
  {
    x: 180,
    y: 34,
    r: 18,
    pods: [
      [10, -8],
      [-10, 8],
      [8, 10],
    ],
  },
] as const;
const tone = (n: number, i: number) =>
  n === 1 && i === 1 ? 'fill-warning' : n === 1 && i === 6 ? 'fill-critical' : 'fill-ok';
</script>

<template>
  <div
    class="flex h-[104px] items-center overflow-hidden rounded-control border border-border bg-bg px-4"
    aria-hidden="true"
  >
    <div v-if="kind === 'website'" class="flex w-full flex-col gap-3">
      <div class="flex items-center gap-2 font-mono text-12">
        <span class="truncate rounded-control bg-surface-2 px-2 py-0.5 text-text-muted">
          GET {{ host || 'shop.example' }}
        </span>
        <span class="text-text-subtle">→</span>
        <span class="rounded-control border border-primary-border px-2 py-0.5 text-ok-text">
          200 · 212 ms
        </span>
      </div>
      <div class="flex h-6 items-end gap-[3px]">
        <span
          v-for="(h, i) in BARS"
          :key="i"
          class="w-full rounded-[2px] bg-ok"
          :style="{ height: `${h * 10}%`, opacity: 0.45 + (h / 10) * 0.55 }"
        />
      </div>
    </div>

    <svg v-else-if="kind === 'kubernetes'" viewBox="0 0 220 68" class="mx-auto h-[68px]">
      <g v-for="(node, n) in NODES" :key="n">
        <circle
          :cx="node.x"
          :cy="node.y"
          :r="node.r"
          class="fill-primary-soft stroke-primary-border"
          stroke-dasharray="2 2"
        />
        <circle :cx="node.x" :cy="node.y" r="4" class="fill-none stroke-text-muted" />
        <circle
          v-for="(p, i) in node.pods"
          :key="i"
          :cx="node.x + p[0]"
          :cy="node.y + p[1]"
          r="2.6"
          :class="tone(n, i)"
        />
      </g>
    </svg>

    <ul v-else class="flex w-full flex-col gap-2 font-mono text-12">
      <li class="flex items-center gap-2">
        <span class="size-1.5 rounded-full bg-ok" />
        <span class="flex-1 text-text">nginx.service</span>
        <span class="font-sans text-12 text-text-muted">{{ $t('activation.art.running') }}</span>
      </li>
      <li class="flex items-center gap-2">
        <span class="size-1.5 rounded-full bg-ok" />
        <span class="flex-1 text-text">postgres (docker)</span>
        <span class="font-sans text-12 text-text-muted">{{ $t('activation.art.running') }}</span>
      </li>
      <li class="flex items-center gap-2">
        <span class="size-1.5 rounded-full bg-warning" />
        <span class="flex-1 text-text">backup.timer</span>
        <span class="font-sans text-12 text-warning-text">{{ $t('activation.art.missed') }}</span>
      </li>
    </ul>
  </div>
</template>
