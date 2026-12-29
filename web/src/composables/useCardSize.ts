// SPDX-License-Identifier: AGPL-3.0-only
import { computed, type Ref } from 'vue';
import { useWidth } from './useWidth';

export type CardSize = 'wide' | 'middle' | 'narrow';
/** How much room a scene itself has: a full row, a short one beside its side box, or a phone's. */
export type SceneShape = 'wide' | 'mid' | 'tall';

/**
 * How much room the Security card has (ADR-360). It is measured, not taken from the window,
 * because the menu can be folded.
 */
export function useCardSize(el: Ref<HTMLElement | null | undefined>) {
  const width = useWidth(el);
  const size = computed<CardSize>(() =>
    !width.value || width.value >= 1060 ? 'wide' : width.value >= 720 ? 'middle' : 'narrow',
  );
  const shape = computed<SceneShape>(() =>
    size.value === 'narrow' && width.value < 556
      ? 'tall'
      : size.value === 'middle' && width.value < 848
        ? 'mid'
        : 'wide',
  );
  return { width, size, shape };
}
