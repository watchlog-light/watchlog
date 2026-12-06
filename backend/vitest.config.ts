// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The backend's tests, and ee/backend's when ee/ is there (ADR-232).
    include: ['test/**/*.test.ts', '../ee/backend/test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Messages at once: the warning hold (quiet alerts) is on only in the tests about it.
    setupFiles: ['test/setup-each.ts'],
    // Integration tests share one PostgreSQL database; run files one at a time.
    fileParallelism: false,
    // Many tests build their own instance (an org, a licence, the demo); on a busy CI runner
    // that has taken over vitest's default 5 s (two releases in one day stopped on it).
    testTimeout: 20_000,
  },
});
