// SPDX-License-Identifier: AGPL-3.0-only
// What a machine can run out of or wait for (ADR-339), as GET …/machine-limits says it.

export const LIMITS = [
  'inodes',
  'read_only',
  'conntrack',
  /** Connections a machine's own listeners had no room for in 5 minutes; a container's own. */
  'not_accepted',
  'not_accepted_container',
  /** Connections waiting to be accepted by one listener. */
  'waiting',
  'open_files',
  'open_files_group',
  'disk_wait',
  'io_stall',
  'memory_stall',
  'volume_inodes',
  'clock',
] as const;
export type Limit = (typeof LIMITS)[number];

export interface MachineLimit {
  limit: Limit;
  /** The node or server; null for a claim. */
  machine: string | null;
  /** The mount point (inodes, read_only) or the disk (disk_wait). */
  at: string | null;
  object: {
    kind: 'pod' | 'container' | 'service' | 'process' | 'claim';
    name: string;
    namespace?: string;
  } | null;
  /** The service a process group belongs to. */
  unit: string | null;
  port: number | null;
  value: number;
  since: string | null;
}
