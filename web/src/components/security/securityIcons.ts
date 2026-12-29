// SPDX-License-Identifier: AGPL-3.0-only
// The Security page's icons (the design's names in Lucide): an open door and a lock for the
// lanes, one for each area.
import { Box, DoorOpen, FileText, Globe, Key, Lock, RefreshCw, SquareTerminal } from '@lucide/vue';
import type { SecurityArea } from '@watchlog/security-words';
import type { Component } from 'vue';

export const LANE_ICON: Record<'door' | 'lock', Component> = { door: DoorOpen, lock: Lock };

export const AREA_ICON: Record<SecurityArea, Component> = {
  ports: DoorOpen,
  logins: Key,
  programs: SquareTerminal,
  changes: FileText,
  network: Globe,
  containers: Box,
  updates: RefreshCw,
};
