// SPDX-License-Identifier: AGPL-3.0-only
import { ref, watch, type Ref } from 'vue';
import { FOLDING_GROUPS, type FoldingGroup } from '@/router';

const KEY = 'watchlog.navGroups';

export type GroupsOpen = Record<FoldingGroup, boolean>;
const closed = (): GroupsOpen =>
  Object.fromEntries(FOLDING_GROUPS.map((g) => [g, false])) as GroupsOpen;

function read(key: string): GroupsOpen {
  const open = closed();
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null') as unknown;
    if (raw && typeof raw === 'object')
      for (const g of FOLDING_GROUPS) open[g] = (raw as Record<string, unknown>)[g] === true;
  } catch {
    // Storage unavailable or unreadable: every group closed.
  }
  return open;
}

/**
 * The sidebar's groups that open and close (1.15.0): closed at first, each as the user left it
 * in this browser, per user (like the selected cluster). The sidebar opens the current page's
 * group, which then stays open. Storage can refuse (private windows): then it lasts the visit.
 */
export function useNavGroups(userId: () => string | null | undefined): {
  open: Ref<GroupsOpen>;
  toggle(group: FoldingGroup): void;
  reveal(group: FoldingGroup): void;
} {
  const key = () => `${KEY}.${userId() ?? ''}`;
  const open = ref<GroupsOpen>(read(key()));
  // Another user in this browser has their own groups.
  watch(userId, () => (open.value = read(key())));
  function save() {
    // Before sign-in there is nobody to remember it for.
    if (!userId()) return;
    try {
      globalThis.localStorage?.setItem(key(), JSON.stringify(open.value));
    } catch {
      // Not remembered this time.
    }
  }
  function toggle(group: FoldingGroup) {
    open.value = { ...open.value, [group]: !open.value[group] };
    save();
  }
  function reveal(group: FoldingGroup) {
    if (open.value[group]) return;
    open.value = { ...open.value, [group]: true };
    save();
  }
  return { open, toggle, reveal };
}
