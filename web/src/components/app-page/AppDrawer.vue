<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';

// The application page's drawer (1.6, ADR-255; the design NginxDrawer): from the right, 560 px
// (wide for a whole list), the page dimmed behind, full screen on phones. Esc closes, focus
// stays inside and returns where it was; ↑ and ↓ move to the previous or next row.
const props = defineProps<{ eyebrow: string; title: string; wide?: boolean; nav?: boolean }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ prev: []; next: [] }>();

function key(e: KeyboardEvent) {
  if (!props.nav || e.altKey || e.ctrlKey || e.metaKey) return;
  const el = e.target as HTMLElement | null;
  if (
    el &&
    (el.closest('input, textarea, select, [role="listbox"], [role="radiogroup"], svg[tabindex]') ||
      el.isContentEditable)
  )
    return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    emit('next');
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    emit('prev');
  }
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-40 bg-page-scrim backdrop-blur-[1px]"
        data-testid="drawer-scrim"
      />
      <DialogContent
        :class="[
          'app-page fixed inset-y-0 right-0 z-50 flex w-full flex-col gap-[18px] overflow-y-auto bg-page-drawer px-7 py-[26px] text-page-text shadow-page-drawer outline-none max-md:px-4 max-md:py-5',
          wide ? 'md:w-[min(1120px,94vw)]' : 'md:w-[560px]',
        ]"
        data-testid="drawer"
        :data-wide="wide ? 'true' : 'false'"
        @keydown="key"
      >
        <div class="flex items-center gap-2.5">
          <span class="app-eyebrow">{{ eyebrow }}</span>
          <span class="ml-auto text-13 text-page-muted max-md:hidden">{{
            nav ? $t('appPage.drawer.keysNav') : $t('appPage.drawer.keys')
          }}</span>
          <button
            type="button"
            class="ml-auto min-h-11 rounded-[8px] px-3 py-1 text-13 text-page-muted hover:bg-page-raised hover:text-page-text md:hidden"
            data-testid="drawer-close"
            @click="open = false"
          >
            {{ $t('appPage.drawer.close') }}
          </button>
        </div>
        <div class="flex flex-col gap-1.5">
          <DialogTitle
            class="text-[26px] leading-tight font-bold tracking-[-0.02em] break-words text-page-text"
            data-testid="drawer-title"
          >
            {{ title }}
          </DialogTitle>
          <DialogDescription v-if="$slots.sub" as="div" class="text-14 text-page-muted"
            ><slot name="sub"
          /></DialogDescription>
          <DialogDescription v-else class="sr-only">{{ eyebrow }}</DialogDescription>
        </div>
        <slot />
        <div v-if="$slots.footer" class="mt-auto flex gap-2.5 pt-2"><slot name="footer" /></div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
