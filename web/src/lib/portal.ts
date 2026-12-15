// SPDX-License-Identifier: AGPL-3.0-only
import type { InjectionKey, Ref } from 'vue';

/**
 * Where dialogs and drawers render (1.15.3). The page's body, unless a part of the page is in
 * full screen: only that element is shown then, so what opens from it must render inside it.
 * Vitals' map panel provides itself while it is in full screen.
 */
export const PORTAL_TO: InjectionKey<Readonly<Ref<HTMLElement | null>>> = Symbol('portal-to');
