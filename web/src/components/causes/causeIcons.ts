// SPDX-License-Identifier: AGPL-3.0-only
// The lucide icon of each kind of circle in a cause chain (lib/cause-chain.ts) and of each
// result in "What we checked"'s strip (1.12.0, ADR-278).
import {
  Activity,
  ArrowDown,
  ArrowRightLeft,
  Ban,
  Bell,
  Box,
  CalendarClock,
  Check,
  CircleHelp,
  Clock,
  Cpu,
  Database,
  FileXCorner,
  Gauge,
  GitCommitHorizontal,
  Globe,
  HardDrive,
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
  StepForward,
  TrendingUp,
  TriangleAlert,
  Unlink,
  User,
  Zap,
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
  config: FileXCorner,
  storage: HardDrive,
  start: StepForward,
  user: User,
  health: Activity,
  late: Clock,
  quota: Gauge,
  refused: Ban,
  crash: Zap,
  traffic: TrendingUp,
  loss: ArrowRightLeft,
  alert: Bell,
  cluster: Layers,
  checks: ListChecks,
};

/**
 * A check's small round status icon: explains it (neutral, the cause's own icon: ADR-286),
 * a lead (warning), fine (ok), couldn't run or doesn't apply (faint).
 */
export const CHECK_STATUS: Record<
  CauseCheck['result'],
  { icon: Component; circle: string; icon_: string }
> = {
  explains: { icon: Route, circle: 'bg-cause-soft', icon_: 'text-text' },
  possible: { icon: TriangleAlert, circle: 'bg-warning/15', icon_: 'text-warning-text' },
  ok: { icon: Check, circle: 'bg-ok/10', icon_: 'text-ok-text' },
  not_run: { icon: CircleHelp, circle: 'bg-cause-faint', icon_: 'text-text-muted' },
  not_applicable: { icon: Minus, circle: 'bg-cause-faint', icon_: 'text-text-subtle' },
};
