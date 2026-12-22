// SPDX-License-Identifier: AGPL-3.0-only
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/**
 * An element's width in px, 0 until it is mounted. For what depends on the room in the content
 * pane, which a media query can't see: the scenario guide takes 348 px of it.
 */
export function useWidth(el: Ref<HTMLElement | null | undefined>) {
  const width = ref(0);
  let watcher: ResizeObserver | undefined;
  const measure = () => (width.value = el.value?.getBoundingClientRect().width ?? 0);
  onMounted(() => {
    measure();
    if (typeof ResizeObserver === 'undefined' || !el.value) return;
    watcher = new ResizeObserver(measure);
    watcher.observe(el.value);
  });
  onBeforeUnmount(() => watcher?.disconnect());
  return width;
}
