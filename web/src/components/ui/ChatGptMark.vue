<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
// OpenAI's Blossom on a control that connects to ChatGPT, and nowhere else (ADR-277,
// TRADEMARKS.md). The files are OpenAI's exactly as provided, served as they are (`?no-inline`,
// not re-encoded into the page): white on the dark theme, black on the light one, never
// recoloured or cropped. Uncropped, the file's own clear space makes a
// 28 px box show a ~14 px mark; the negative margin gives it an icon's 16 px in the row, well
// under WatchLog's 32 px logo. Decorative: the control's text names the action.
import black from '@/assets/brands/openai-blossom-black.svg?no-inline';
import white from '@/assets/brands/openai-blossom-white.svg?no-inline';
</script>

<template>
  <img
    :src="white"
    alt=""
    aria-hidden="true"
    width="28"
    height="28"
    class="-m-1.5 size-7 shrink-0 light:hidden"
    data-testid="chatgpt-mark"
  />
  <img
    :src="black"
    alt=""
    aria-hidden="true"
    width="28"
    height="28"
    class="-m-1.5 hidden size-7 shrink-0 light:block"
    data-testid="chatgpt-mark-light"
  />
</template>
