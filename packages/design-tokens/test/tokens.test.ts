// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The dashboard's colour tokens from SPEC §11.1, with the neutral palette from ADR-038, in order:
// dark, the default `:root`, exactly as before the light theme (ADR-228) and again since ADR-329.
const SPEC_TOKENS: Record<string, string> = {
  '--bg': '#0e0f11',
  '--surface-1': '#15171a',
  '--surface-2': '#1b1e22',
  '--surface-3': '#22252a',
  '--border': '#2a2e34',
  '--border-strong': '#3a3f46',
  '--text': '#e8eaed',
  '--text-muted': '#9ba1a9',
  '--text-subtle': '#6b7179',
  '--primary': '#22c55e',
  '--primary-hover': '#16a34a',
  '--primary-soft': 'rgba(34, 197, 94, 0.12)',
  '--primary-glow': 'rgba(34, 197, 94, 0.35)',
  '--on-primary': '#04140a',
  '--ok': '#22c55e',
  '--warning': '#f5a524',
  '--critical': '#f04438',
  '--info': '#3b9eff',
};

// ADR-228's tokens for text in the status and primary colours, in dark equal to the colours
// used for that text before, so dark looks exactly as it did.
const TEXT_TOKENS_DARK: Record<string, string> = {
  '--ok-text': '#22c55e',
  '--warning-text': '#f5a524',
  '--critical-text': '#f04438',
  '--info-text': '#3b9eff',
  '--link': '#22c55e',
  '--primary-border': 'rgba(34, 197, 94, 0.4)',
  // The danger button's text: the old `text-text` in dark.
  '--on-critical': '#e8eaed',
};

const CHART_DARK = [
  '#22c55e',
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
// The marketing site's own values (ADR-327, ADR-329).
const siteDark = block('.scope-dark');
const siteLight = block('.scope-light');
const colours = (m: Map<string, string>) => [...m.keys()].filter((k) => !k.startsWith('--shadow'));

describe('tokens.css', () => {
  it('keeps dark, the default, exactly as before', () => {
    const colourTokens = [...dark].filter(
      ([name]) =>
        !name.startsWith('--chart-') &&
        !name.startsWith('--shadow') &&
        !name.startsWith('--page-') &&
        !name.startsWith('--wc-') &&
        !name.startsWith('--pb-') &&
        !name.startsWith('--sec-') &&
        !name.startsWith('--sc-') &&
        !name.startsWith('--pay-') &&
        !name.includes('cause-') &&
        !name.startsWith('--pro') &&
        !(name in TEXT_TOKENS_DARK),
    );
    expect(Object.fromEntries(colourTokens)).toEqual(SPEC_TOKENS);
    expect(Object.fromEntries([...dark].filter(([n]) => n in TEXT_TOKENS_DARK))).toEqual(
      TEXT_TOKENS_DARK,
    );
    expect(Array.from({ length: 8 }, (_, i) => dark.get(`--chart-${i + 1}`))).toEqual(CHART_DARK);
    expect(css).toMatch(/\n:root \{\s*color-scheme: dark;/);
    expect(css).toMatch(/:root\[data-theme='dark'\] \{\s*color-scheme: dark;\s*\}/);
  });

  it('declares the eight-colour chart palette', () => {
    const chart = [...dark.keys()].filter((name) => name.startsWith('--chart-'));
    expect(chart).toEqual(Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`));
  });

  it('light overrides every colour token, and only those', () => {
    expect(css).toMatch(/:root\[data-theme='light'\] \{\s*color-scheme: light;/);
    expect(colours(light).sort()).toEqual(colours(dark).sort());
    expect(light.has('--shadow')).toBe(true);
    expect(light.has('--shadow-lg')).toBe(true);
  });

  // One part of a page in either theme (ADR-326), with the site's own values (ADR-329): every
  // name `:root` has, or a part of a page would keep the dashboard's colour for it. Last in the
  // file: on <html> a scope is as specific as `:root`, so the order decides.
  it('a scope sets every token, and comes after the dashboard', () => {
    expect([...siteDark.keys()]).toEqual([...dark.keys()]);
    expect([...siteLight.keys()].sort()).toEqual([...light.keys()].sort());
    expect(css).toMatch(/\n\.scope-dark \{\s*color-scheme: dark;/);
    expect(css).toMatch(/\n\.scope-light \{\s*color-scheme: light;/);
    expect(css.match(/^\.scope-(dark|light)\b/gm)).toHaveLength(2);
    expect(css.indexOf('\n.scope-dark {')).toBeGreaterThan(css.lastIndexOf('\n:root'));
  });

  it("keeps the site's values", () => {
    const pick = (t: Map<string, string>) =>
      ['--bg', '--surface-1', '--text', '--primary', '--warning', '--critical'].map((k) =>
        t.get(k),
      );
    expect(pick(siteDark)).toEqual([
      '#0e1014',
      '#15181e',
      '#f1f3f6',
      '#2ee59a',
      '#f2913d',
      '#ff5a5f',
    ]);
    expect(pick(siteLight)).toEqual([
      '#f6f7f9',
      '#ffffff',
      '#111418',
      '#0f7c45',
      '#e0711f',
      '#d61f3c',
    ]);
  });

  it('every token Tailwind maps exists', () => {
    const theme = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');
    for (const m of theme.matchAll(/--(?:color|shadow)-[\w-]+:\s*var\((--[\w-]+)\)/g))
      expect(dark.has(m[1]!), m[1]).toBe(true);
  });
});

// The application page's style (1.6, ADR-252): dark is the design's values exactly.
const PAGE_DARK: Record<string, string> = {
  '--page-bg': '#0b0c0f',
  '--page-panel': '#13151a',
  '--page-raised': '#191c22',
  '--page-hairline': '#22262d',
  '--page-text': '#eceef1',
  '--page-muted': '#8b929c',
  '--page-faint': '#5d646e',
  '--page-green': '#22c55e',
  '--page-green-text': '#4ade80',
  '--page-red': '#f25f5c',
  '--page-red-text': '#ff9a96',
  '--page-amber': '#f5b84a',
  '--page-blue': '#5aa9ff',
  '--page-violet': '#a78bfa',
  '--page-cta': '#eceef1',
  '--page-on-cta': '#0b0c0f',
  '--page-drawer': '#111318',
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
      '--page-muted',
      '--page-red-text',
      '--page-amber-text',
      '--page-green-text',
    ])
      for (const bg of ['--page-panel', '--page-bg', '--page-drawer'])
        expect(contrast(t.get(k)!, t.get(bg)!), `${k} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.get('--page-on-cta')!, t.get('--page-cta')!)).toBeGreaterThanOrEqual(4.5);
  });
});

// What changed (1.10.0): the design's values in dark; amber, blue and green read as text (the
// multiple, "usually …") at 4.5 on the page's panels in both themes.
const WC_DARK: Record<string, string> = {
  '--wc-blue': '#4b9cf5',
  '--wc-amber': '#e8b44c',
  '--wc-green': '#3ecf8e',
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

// Security (SPEC §4.20): the design's values, and its words on them: a command on its block, a
// tile's name and its "2 to fix".
const SEC: Record<string, [dark: string, light: string]> = {
  '--sec-code': ['#0b0c0f', '#e6e9ed'],
  '--sec-green-node': ['#10291a', '#e9f7ee'],
  '--sec-amber-node': ['#2c2110', '#fff5e2'],
  '--sec-amber-tile': ['#29221a', '#fff1da'],
};
describe('the Security tokens', () => {
  it('are the design in both themes', () => {
    for (const [k, [d, l]] of Object.entries(SEC))
      expect([dark.get(k), light.get(k)], k).toEqual([d, l]);
  });
  it.each(['dark', 'light'])('read in %s', (theme) => {
    const t = theme === 'dark' ? dark : light;
    for (const [text, bg] of [
      ['--page-text', '--sec-code'],
      ['--page-text', '--sec-amber-tile'],
      ['--page-amber-text', '--sec-amber-tile'],
      ['--page-amber-text', '--sec-amber-node'],
      ['--page-green-text', '--sec-green-node'],
      ['--page-muted', '--page-raised'],
      ['--page-text', '--page-raised'],
    ])
      expect(contrast(t.get(text!)!, t.get(bg!)!), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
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

describe.each([
  ['dark', dark],
  ['light', light],
])('contrast in %s', (theme, t) => {
  const get = (k: string) => t.get(k) ?? dark.get(k)!;
  const TEXT = [
    '--text',
    '--text-muted',
    '--ok-text',
    '--warning-text',
    '--critical-text',
    '--info-text',
    '--link',
  ];
  it.each(TEXT)('%s is at least 4.5 on bg and surface-1', (token) => {
    expect(contrast(get(token), get('--bg'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(get(token), get('--surface-1'))).toBeGreaterThanOrEqual(4.5);
  });
  it('on-primary is at least 4.5 on primary', () => {
    expect(contrast(get('--on-primary'), get('--primary'))).toBeGreaterThanOrEqual(4.5);
  });
  // Dark keeps its look (3.0, bold text on a button); light's danger button reads at AA.
  it('on-critical is at least 3 on critical, and 4.5 in light', () => {
    expect(contrast(get('--on-critical'), get('--critical'))).toBeGreaterThanOrEqual(
      theme === 'light' ? 4.5 : 3,
    );
  });
  const LARGE = [
    '--text-subtle',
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

// The site's text sits on its nested panels too, and its orange and red differ without red-green
// colour vision (deuteranopia, Machado 2009), as fill and as text (ADR-327).
describe.each([
  ['dark', siteDark],
  ['light', siteLight],
])("the site's %s scope", (_theme, t) => {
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
      expect(contrast(t.get(token)!, t.get(bg)!), bg).toBeGreaterThanOrEqual(4.5);
  });
  it('text on the buttons is at least 4.5', () => {
    for (const k of ['primary', 'critical'])
      expect(contrast(t.get(`--on-${k}`)!, t.get(`--${k}`)!), k).toBeGreaterThanOrEqual(4.5);
  });
  it('warning and critical differ for a colour-blind reader', () => {
    expect(cvdDistance(t.get('--warning')!, t.get('--critical')!)).toBeGreaterThanOrEqual(20);
    expect(cvdDistance(t.get('--warning-text')!, t.get('--critical-text')!)).toBeGreaterThanOrEqual(
      20,
    );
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

// The Problems page (ADR-334): the design's orange and strip colours in both themes, and every
// text of the page at 4.5 on what it stands on (a wash is mixed with the card under it).
const PB = {
  dark: {
    '--pb-line': '#f08a3c',
    '--pb-fine': '#6b7179',
    '--pb-on': '#2e7354',
    '--pb-off': '#c56f2c',
    '--pb-picked': 'rgba(233, 127, 45, 0.16)',
  },
  light: {
    '--pb-line': '#e0701c',
    '--pb-fine': '#a3abb6',
    '--pb-on': '#9fd0b6',
    '--pb-off': '#f2ab74',
    '--pb-picked': '#fde8d6',
  },
} as const;
describe.each([
  ['dark', dark],
  ['light', light],
] as const)('the Problems page tokens in %s', (theme, t) => {
  /** `rgba(r, g, b, a)` over an opaque colour, as a hex colour. */
  const over = (colour: string, ground: string) => {
    const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(colour);
    if (!m) return colour;
    const a = Number(m[4]);
    const channel = (i: number) =>
      Math.round(
        Number(m[i + 1]) * a + Number.parseInt(ground.slice(1 + i * 2, 3 + i * 2), 16) * (1 - a),
      )
        .toString(16)
        .padStart(2, '0');
    return `#${channel(0)}${channel(1)}${channel(2)}`;
  };
  const card = t.get('--surface-1')!;
  const picked = over(t.get('--pb-picked')!, card);
  it('are the design', () => {
    for (const [k, want] of Object.entries(PB[theme])) expect(t.get(k), k).toBe(want);
  });
  it('read at 4.5: the first line, the value, a picked row and the cause tile', () => {
    for (const k of ['--pb-hot', '--pb-warm', '--pb-done', '--pb-value'])
      expect(contrast(t.get(k)!, card), k).toBeGreaterThanOrEqual(4.5);
    for (const k of ['--text', '--pb-picked-muted', '--pb-picked-ink'])
      expect(contrast(t.get(k)!, picked), k).toBeGreaterThanOrEqual(4.5);
    const done = over(t.get('--pb-done-soft')!, card);
    expect(contrast(t.get('--pb-done')!, done)).toBeGreaterThanOrEqual(4.5);
  });
  it('tells a problem from what is fine: 3 to 1 on the card for the orange line', () => {
    expect(contrast(t.get('--pb-line')!, card)).toBeGreaterThanOrEqual(3);
    expect(cvdDistance(t.get('--pb-on')!, t.get('--pb-off')!)).toBeGreaterThanOrEqual(20);
    expect(cvdDistance(t.get('--pb-fine')!, t.get('--pb-line')!)).toBeGreaterThanOrEqual(20);
  });
});
