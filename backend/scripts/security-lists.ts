// SPDX-License-Identifier: AGPL-3.0-only

// pnpm --filter @watchlog/backend security:lists: builds Security's lists (ADR-351, ADR-356) into
// backend/assets/security/. Part of every release (docs/dev/releasing.md). A list that doesn't look
// right beside the committed one isn't written.
import {
  readLists,
  readNetwork,
  readPools,
  writeLists,
  writeNetwork,
} from '../src/modules/security/lists/files.js';
import { buildChecked } from '../src/modules/security/lists/build.js';
import { httpGet } from '../src/modules/security/lists/fetch.js';
import { networkChecked } from '../src/modules/security/lists/network.js';
import { size } from '../src/modules/security/lists/types.js';

const get = httpGet();
const network = await networkChecked(get, readPools(), readNetwork());
writeNetwork(network);
console.log(
  `Tor of ${network.date}: ${network.relays.length} addresses; ${network.pools.length} names of mining pools`,
);
if (!process.argv.includes('--network')) {
  const next = await buildChecked(get, readLists());
  writeLists(next);
  const n = (['ubuntu', 'redhat', 'debian'] as const)
    .map((k) => `${k} ${size(next[k])}`)
    .join(', ');
  console.log(
    `the catalog of ${next.date}: ${next.count} holes, ${Object.keys(next.names).length} of them in packages (${n})`,
  );
}
