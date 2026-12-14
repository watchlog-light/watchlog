// SPDX-License-Identifier: AGPL-3.0-only
/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1": Vitals' replay of the last 24 hours (lib/flags.ts). */
  readonly VITE_VITALS_REPLAY?: string;
}
