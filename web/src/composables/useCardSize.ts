// SPDX-License-Identifier: AGPL-3.0-only
import { computed, type Ref } from 'vue';
import { useWidth } from './useWidth';

export type CardSize = 'wide' | 'middle' | 'narrow';

/**
 * How much room the Security card has (ADR-360). It is measured, not taken from the window,
 * because the menu can be folded. `tight`: a scene has the room of a phone, whether its side box
 * stands below it or beside it.
 */
export function useCardSize(el: Ref<HTMLElement | null | undefined>) {
  const width = useWidth(el);
  const size = computed<CardSize>(() =>
    !width.value || width.value >= 1060 ? 'wide' : width.value >= 720 ? 'middle' : 'narrow',
  );
  const tight = computed(
    () =>
      (size.value === 'narrow' && width.value < 556) ||
      (size.value === 'middle' && width.value < 848),
  );
  return { width, size, tight };
}
