// SPDX-License-Identifier: AGPL-3.0-only
// The icon of each tab of the Security card, as drawn (ADR-360). `size` and `stroke-width` work as
// on the icons of the library.
import { h, type FunctionalComponent } from 'vue';
import type { Tab } from '@/lib/securityScenes';

const PATHS: Record<Tab, string> = {
  now: 'M12 12h.01M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7M5.6 18.4a9 9 0 010-12.8M18.4 5.6a9 9 0 010 12.8',
  ports: 'M6 21V4h9v17M15 6h3v15M3 21h18M11 12h.01',
  logins: 'M8 11a4 4 0 100 8 4 4 0 000-8zM11 12l8-8M16 7l3 3',
  containers: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  programs: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
  changes: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4',
  network:
    'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  updates: 'M20 11a8 8 0 00-14.5-4L3 9.5M3 4v5.5h5.5M4 13a8 8 0 0014.5 4l2.5-2.5M21 20v-5.5h-5.5',
};

type Icon = FunctionalComponent<{ size?: number; strokeWidth?: number }>;
const icon = (d: string): Icon => {
  const its: Icon = ({ size = 24, strokeWidth = 1.9 }) =>
    h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': strokeWidth,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
      [h('path', { d })],
    );
  its.props = { size: Number, strokeWidth: Number };
  return its;
};
export const TAB_ICON = Object.fromEntries(
  Object.entries(PATHS).map(([tab, d]) => [tab, icon(d)]),
) as Record<Tab, Icon>;
