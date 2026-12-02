// SPDX-License-Identifier: AGPL-3.0-only
// Every application page's definition, found by its file (web/src/apps/<type>/page.ts, default
// export): adding an application adds files and edits nothing here (docs/dev/application-page.md).
import type { AppPageDef } from './types';

const found = import.meta.glob<{ default: AppPageDef }>('./*/page.ts', { eager: true });

export const APP_PAGES: Record<string, AppPageDef> = Object.fromEntries(
  Object.values(found).map((m) => [m.default.type, m.default]),
);

/** The definition of an application type's page on one scroll, if it has one. */
export const appPageOf = (type: string): AppPageDef | undefined => APP_PAGES[type];
