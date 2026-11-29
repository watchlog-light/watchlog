// SPDX-License-Identifier: AGPL-3.0-only
// Prints the backend test files of shard <i> of <n>, one absolute path a line (ADR-250).
// The files are exactly those `vitest list` reports for the same arguments, each in one shard;
// they are spread heaviest first onto the lightest shard, by the seconds each took in CI
// (backend-test-weights.json; a file not listed there counts as the median). Vitest's own
// --shard splits by a hash of the path, which put four of the five slowest files in one shard.
// Usage, in backend/: pnpm exec vitest run $(node ../scripts/ci/backend-shard.mjs 1 4 [--exclude …])
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [index, count, ...listArgs] = process.argv.slice(2);
const i = Number(index);
const n = Number(count);
if (!Number.isInteger(i) || !Number.isInteger(n) || i < 1 || i > n) {
  console.error('usage: backend-shard.mjs <i> <n> [vitest list arguments]');
  process.exit(2);
}
const files = execFileSync('pnpm', ['exec', 'vitest', 'list', '--filesOnly', ...listArgs], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
})
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.endsWith('.test.ts'));
if (files.length === 0) {
  console.error('vitest listed no test files');
  process.exit(1);
}
const weights = JSON.parse(readFileSync(new URL('./backend-test-weights.json', import.meta.url)));
const known = Object.values(weights).sort((a, b) => a - b);
const median = known[Math.floor(known.length / 2)] ?? 1;
const weight = (file) => weights[file] ?? median;

const shards = Array.from({ length: n }, () => ({ load: 0, files: [] }));
for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
  const lightest = shards.reduce((min, s) => (s.load < min.load ? s : min));
  lightest.files.push(file);
  lightest.load += weight(file);
}
console.error(
  `shard ${i}/${n}: ${shards[i - 1].files.length} of ${files.length} files, ~${shards[i - 1].load} s ` +
    `(shards: ${shards.map((s) => s.load).join(', ')} s)`,
);
// Absolute paths: vitest takes its arguments as path filters, and test/x.test.ts would also
// match ../ee/backend/test/x.test.ts.
for (const file of shards[i - 1].files) console.log(resolve(file));
