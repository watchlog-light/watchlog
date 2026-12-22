// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The colour tokens from SPEC §11.1, with the panel's look from ADR-327, in order: dark,
// the default `:root`.
const SPEC_TOKENS: Record<string, string> = {
  '--bg': '#0e1014',
  '--surface-1': '#15181e',
  '--surface-2': '#1c2027',
  '--surface-3': '#252a33',
  '--border': '#262b34',
  '--border-strong': '#3d4452',
  '--text': '#f1f3f6',
  '--text-muted': '#a9b0bc',
  '--text-subtle': '#828a97',
  '--primary': '#2ee59a',
  '--primary-hover': '#26c986',
  '--primary-soft': 'rgba(46, 229, 154, 0.12)',
  '--primary-glow': 'rgba(46, 229, 154, 0.35)',
  '--on-primary': '#06251a',
  '--ok': '#2ee59a',
  '--warning': '#f2913d',
  '--critical': '#ff5a5f',
  '--info': '#3b9eff',
};

// ADR-228's tokens for text in the status and primary colours: since ADR-327 warning and
// critical have a paler text colour in dark too.
const TEXT_TOKENS_DARK: Record<string, string> = {
  '--ok-text': '#2ee59a',
  '--warning-text': '#ffb37d',
  '--critical-text': '#ff9a9d',
  '--info-text': '#3b9eff',
  '--link': '#2ee59a',
  '--primary-border': 'rgba(46, 229, 154, 0.4)',
  // The danger button's text: dark on the bright red (ADR-327).
  '--on-critical': '#2b0608',
};

const CHART_DARK = [
  '#2ee59a',
  '#3b9eff',
  '#f5a524',
  '#a78bfa',
  '#2dd4bf',
  '#f472b6',
  '#fb923c',
  '#94a3b8',
];

const css = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');

/** The declarations of the rule that names a selector in its list. */
function block(selector: string): Map<string, string> {
  const rule = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)].find(
    (m) => m[1]!.split(',').some((s) => s.trim() === selector),
  );
  if (!rule) throw new Error(`no ${selector} block`);
  const body = rule[2]!;
  const tokens = new Map<string, string>();
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g))
    tokens.set(match[1]!, match[2]!.trim());
  return tokens;
}
const dark = block(':root');
const light = block(":root[data-theme='light']");
const colours = (m: Map<string, string>) => [...m.keys()].filter((k) => !k.startsWith('--shadow'));

describe('tokens.css', () => {
  it('has the specified dark values', () => {
    const colourTokens = [...dark].filter(
      ([name]) =>
        !name.startsWith('--chart-') &&
        !name.startsWith('--shadow') &&
        !name.startsWith('--page-') &&
        !name.startsWith('--wc-') &&
        !name.includes('cause-') &&
        !name.startsWith('--pro') &&
        !(name in TEXT_TOKENS_DARK),
    );
    expect(Object.fromEntries(colourTokens)).toEqual(SPEC_TOKENS);
    expect(Object.fromEntries([...dark].filter(([n]) => n in TEXT_TOKENS_DARK))).toEqual(
      TEXT_TOKENS_DARK,
    );
    expect(Array.from({ length: 8 }, (_, i) => dark.get(`--chart-${i + 1}`))).toEqual(CHART_DARK);
    expect(css).toMatch(/:root,\s*\.scope-dark \{\s*color-scheme: dark;/);
    expect(css).toMatch(/:root\[data-theme='dark'\] \{\s*color-scheme: dark;\s*\}/);
  });

  it('declares the eight-colour chart palette', () => {
    const chart = [...dark.keys()].filter((name) => name.startsWith('--chart-'));
    expect(chart).toEqual(Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`));
  });

  it('light overrides every colour token, and only those', () => {
    expect(css).toMatch(/:root\[data-theme='light'\],\s*\.scope-light \{\s*color-scheme: light;/);
    expect(colours(light).sort()).toEqual(colours(dark).sort());
    expect(light.has('--shadow')).toBe(true);
    expect(light.has('--shadow-lg')).toBe(true);
  });

  // One part of a page in either theme (ADR-326): the same rules as the themes, so the values
  // can never differ, and no third place where a colour is written.
  it('a scope holds exactly its theme', () => {
    expect(block('.scope-dark')).toEqual(dark);
    expect(block('.scope-light')).toEqual(light);
    expect(css.match(/\.scope-(dark|light)\b[^{}]*\{/g)).toHaveLength(2);
  });

  it('every token Tailwind maps exists', () => {
    const theme = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');
    for (const m of theme.matchAll(/--(?:color|shadow)-[\w-]+:\s*var\((--[\w-]+)\)/g))
      expect(dark.has(m[1]!), m[1]).toBe(true);
  });
});

// The application page's style (1.6, ADR-252), on the panel's neutrals and status colours (ADR-327).
const PAGE_DARK: Record<string, string> = {
  '--page-bg': '#0e1014',
  '--page-panel': '#15181e',
  '--page-raised': '#1c2027',
  '--page-hairline': '#262b34',
  '--page-text': '#f1f3f6',
  '--page-muted': '#a9b0bc',
  '--page-faint': '#828a97',
  '--page-green': '#2ee59a',
  '--page-green-text': '#2ee59a',
  '--page-red': '#ff5a5f',
  '--page-red-text': '#ff9a9d',
  '--page-amber': '#f2913d',
  '--page-blue': '#5aa9ff',
  '--page-violet': '#a78bfa',
  '--page-cta': '#2ee59a',
  '--page-on-cta': '#06251a',
  '--page-drawer': '#12151a',
  '--page-secondary': 'rgba(255, 255, 255, 0.07)',
  '--page-panel-shadow': 'inset 0 1px 0 rgba(255, 255, 255, 0.04)',
};

describe('the application page tokens', () => {
  it('are the design in dark', () => {
    for (const [k, want] of Object.entries(PAGE_DARK)) expect(dark.get(k), k).toBe(want);
  });
  it.each(['dark', 'light'])('read in %s: text on panels, the call to action', (theme) => {
    const t = theme === 'dark' ? dark : light;
    for (const k of [
      '--page-text',
      '--page-body',
      '--page-muted',
      '--page-faint',
      '--page-red-text',
      '--page-amber-text',
      '--page-green-text',
    ])
      for (const bg of ['--page-panel', '--page-bg', '--page-drawer', '--page-raised'])
        expect(contrast(t.get(k)!, t.get(bg)!), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.get('--page-on-cta')!, t.get('--page-cta')!)).toBeGreaterThanOrEqual(4.5);
  });
});

// What changed (1.10.0): the design's values in dark; amber, blue and green read as text (the
// multiple, "usually …") at 4.5 on the page's panels in both themes.
const WC_DARK: Record<string, string> = {
  '--wc-blue': '#4b9cf5',
  '--wc-amber': '#f2913d',
  '--wc-green': '#2ee59a',
};
describe('the What changed tokens', () => {
  it('are the design in dark', () => {
    for (const [k, want] of Object.entries(WC_DARK)) expect(dark.get(k), k).toBe(want);
  });
  it.each(['dark', 'light'])('read in %s on the panels', (theme) => {
    const t = theme === 'dark' ? dark : light;
    for (const k of ['--wc-blue', '--wc-amber', '--wc-green'])
      for (const bg of ['--page-panel', '--page-bg', '--page-drawer'])
        expect(contrast(t.get(k)!, t.get(bg)!), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
});

// WCAG 2.1 contrast (relative luminance of sRGB hex colours).
function luminance(hex: string): number {
  const v = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(v.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

/** How far apart two colours are (CIE76) as someone without green cones sees them. */
function cvdDistance(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const mix = (k: number[]) => Math.min(1, Math.max(0, k[0]! * r + k[1]! * g + k[2]! * bl));
    const R = mix([0.367322, 0.860646, -0.227968]);
    const G = mix([0.280085, 0.672501, 0.047413]);
    const B = mix([-0.01182, 0.04294, 0.968881]);
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(...p.map((v, i) => v - q[i]!));
}

describe.each([
  ['dark', dark],
  ['light', light],
])('contrast in %s', (_theme, t) => {
  const get = (k: string) => t.get(k) ?? dark.get(k)!;
  const TEXT = [
    '--text',
    '--text-muted',
    '--text-subtle',
    '--ok-text',
    '--warning-text',
    '--critical-text',
    '--info-text',
    '--link',
  ];
  it.each(TEXT)('%s is at least 4.5 on bg, surface-1 and surface-2', (token) => {
    for (const bg of ['--bg', '--surface-1', '--surface-2'])
      expect(contrast(get(token), get(bg)), bg).toBeGreaterThanOrEqual(4.5);
  });
  it('on-primary is at least 4.5 on primary', () => {
    expect(contrast(get('--on-primary'), get('--primary'))).toBeGreaterThanOrEqual(4.5);
  });
  it('on-critical is at least 4.5 on critical', () => {
    expect(contrast(get('--on-critical'), get('--critical'))).toBeGreaterThanOrEqual(4.5);
  });
  // Without red-green colour vision (deuteranopia, Machado 2009) warning and critical still
  // differ, as fill and as text; their icon or word says it in any case (ADR-327).
  it('warning and critical differ for a colour-blind reader', () => {
    expect(cvdDistance(get('--warning'), get('--critical'))).toBeGreaterThanOrEqual(20);
    expect(cvdDistance(get('--warning-text'), get('--critical-text'))).toBeGreaterThanOrEqual(20);
  });
  const LARGE = [
    '--ok',
    '--warning',
    '--critical',
    '--info',
    ...Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`),
  ];
  it.each(LARGE)('%s is at least 3 on surface-1', (token) => {
    expect(contrast(get(token), get('--surface-1'))).toBeGreaterThanOrEqual(3);
  });
});

// Pro (ADR-287): the brand's green, the same as links, and readable on the panels.
describe.each([
  ['dark', dark],
  ['light', light],
])('the Pro tokens in %s', (_theme, t) => {
  it('are the primary and link colours, not info', () => {
    expect(t.get('--pro')).toBe(t.get('--primary'));
    expect(t.get('--pro-text')).toBe(t.get('--link'));
    expect(t.get('--pro')).not.toBe(t.get('--info'));
  });
  it('the badge text reads at 4.5 on the page and the panels', () => {
    for (const bg of ['--bg', '--surface-1'])
      expect(contrast(t.get('--pro-text')!, t.get(bg)!), bg).toBeGreaterThanOrEqual(4.5);
  });
});

// Probable cause (ADR-286): where it starts is the text colour, its icon reads on it, and the
// circle stands out from the panels as a large mark does.
describe.each([
  ['dark', dark],
  ['light', light],
])('the Probable cause tokens in %s', (_theme, t) => {
  it('are the text colour and the page colour, so the cause is neutral', () => {
    expect(t.get('--cause-root')).toBe(t.get('--text'));
  });
  it('the icon on where it starts reads at 4.5, the circle at 3 on the panels', () => {
    expect(contrast(t.get('--on-cause-root')!, t.get('--cause-root')!)).toBeGreaterThanOrEqual(4.5);
    for (const bg of ['--bg', '--surface-1'])
      expect(contrast(t.get('--cause-root')!, t.get(bg)!), bg).toBeGreaterThanOrEqual(3);
  });
});
