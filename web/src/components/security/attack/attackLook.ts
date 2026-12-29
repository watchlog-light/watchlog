// SPDX-License-Identifier: AGPL-3.0-only
// How a circle of an attack looks: its icon by what it is, its colours by how it is now. Red is
// theirs, amber asks, blue stands still, green is dealt with, grey has nothing to do any more.
import {
  Box,
  Check,
  Clock,
  Copyright,
  Crosshair,
  DoorOpen,
  EyeOff,
  FileText,
  Ghost,
  Globe,
  Key,
  LockOpen,
  LogIn,
  ScrollText,
  Server,
  Settings2,
  SquareTerminal,
  UserPlus,
} from '@lucide/vue';
import type { StoryCircle } from '@watchlog/security-words';
import type { Component } from 'vue';
import type { Tone } from '@/lib/attack';

const ICON: Record<StoryCircle['kind'], Component> = {
  who: Ghost,
  door: DoorOpen,
  login: LogIn,
  app: Server,
  box: Box,
  program: SquareTerminal,
  key: Key,
  user: UserPlus,
  job: Clock,
  service: Settings2,
  file: FileText,
  log: ScrollText,
  secret: LockOpen,
  machine: Server,
  // A coin with a C on it, as it is drawn.
  pool: Copyright,
  tor: EyeOff,
  others: Crosshair,
  address: Globe,
};

export function iconOf(c: StoryCircle): Component {
  if (c.state === 'fixed') return Check;
  // An app that started a shell for them is the door they came in through.
  if (c.sub.key === 'is.shell') return DoorOpen;
  return ICON[c.kind];
}
/** The marker of a moment over the chart; an app in one is the door they came in through. */
export const markerIcon = (kind: string): Component =>
  kind === 'app' ? DoorOpen : (ICON[kind as StoryCircle['kind']] ?? FileText);

export const isRound = (c: StoryCircle) => c.side !== 'inside';

export const LOOK: Record<StoryCircle['state'], { box: string; ink: string }> = {
  bad: {
    box: 'border-page-red bg-page-marker-red text-page-red-text shadow-sec-glow',
    ink: 'text-page-red-text',
  },
  odd: {
    box: 'border-page-amber bg-sec-amber-node text-page-amber-text',
    ink: 'text-page-amber-text',
  },
  frozen: {
    box: 'border-page-blue bg-sec-blue-node text-sec-blue-text',
    ink: 'text-sec-blue-text',
  },
  fixed: {
    box: 'border-page-green bg-sec-green-node text-page-green-text',
    ink: 'text-page-green-text',
  },
  gone: { box: 'border-page-neutral bg-page-raised text-page-muted', ink: 'text-page-muted' },
};

export const STROKE: Record<Tone, string> = {
  red: 'stroke-page-red',
  amber: 'stroke-page-amber',
  blue: 'stroke-page-blue',
  grey: 'stroke-page-neutral',
};
