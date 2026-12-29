// SPDX-License-Identifier: AGPL-3.0-only
// Whether this organisation has Pro's parts, and which of them a page can show. In Cloud its plan
// says it, self-hosted its licence; the demo shows them. The backend checks again on every
// request. `known` is false until Cloud's plan has been read, so that nobody with Pro is offered
// it for a moment.
import { computed, type Component } from 'vue';
import { eePart } from '@/ee';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';

export function usePro() {
  const auth = useAuthStore();
  const plan = usePlanStore();
  const on = computed(
    () =>
      auth.demoMode ||
      (auth.isCloud ? plan.info?.proFeatures === true : auth.license?.pro === true),
  );
  const known = computed(() => auth.demoMode || !auth.isCloud || plan.info !== null);
  /** A part of ee/web; null without Pro, and where ee/ isn't built in. */
  const part = (name: string): Component | null => (on.value ? eePart(name) : null);
  return { on, known, part };
}
