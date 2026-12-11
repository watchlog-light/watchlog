// SPDX-License-Identifier: AGPL-3.0-only
// The lucide icon of each kind of circle in a cause chain (lib/cause-chain.ts) and of each
// result in "What we checked"'s strip (1.12.0, ADR-278).
import {
  ArrowDown,
  Bell,
  Box,
  CalendarClock,
  Check,
  CircleHelp,
  Clock,
  Cpu,
  Database,
  GitCommitHorizontal,
  Globe,
  Layers,
  Link2,
  ListChecks,
  MemoryStick,
  Minus,
  Network,
  PackageX,
  Rocket,
  RotateCw,
  Route,
  Server,
  ShieldX,
  TriangleAlert,
  Unlink,
} from '@lucide/vue';
import type { CauseCheck } from '@watchlog/api-types';
import type { Component } from 'vue';
import type { ChainIcon } from '@/lib/cause-chain';

export const CHAIN_ICON: Record<ChainIcon, Component> = {
  connection: Unlink,
  slow: Clock,
  link: Link2,
  workload: Box,
  restart: RotateCw,
  node: Server,
  change: GitCommitHorizontal,
  scale: ArrowDown,
  release: Rocket,
  memory: MemoryStick,
  cpu: Cpu,
  dns: Globe,
  application: Database,
  image: PackageX,
  job: CalendarClock,
  certificate: ShieldX,
  network: Network,
  alert: Bell,
  cluster: Layers,
  checks: ListChecks,
};

/**
 * A check's small round status icon: explains it (info, the cause's own icon), a lead
 * (warning), fine (ok), couldn't run or doesn't apply (neutral).
 */
export const CHECK_STATUS: Record<
  CauseCheck['result'],
  { icon: Component; circle: string; icon_: string }
> = {
  explains: { icon: Route, circle: 'border border-info/60 bg-info/15', icon_: 'text-info-text' },
  possible: { icon: TriangleAlert, circle: 'bg-warning/15', icon_: 'text-warning-text' },
  ok: { icon: Check, circle: 'bg-ok/10', icon_: 'text-ok-text' },
  not_run: { icon: CircleHelp, circle: 'bg-surface-3', icon_: 'text-text-muted' },
  not_applicable: { icon: Minus, circle: 'bg-surface-3', icon_: 'text-text-subtle' },
};
