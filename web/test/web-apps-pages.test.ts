// SPDX-License-Identifier: AGPL-3.0-only
// Traefik's and PHP-FPM's pages on one scroll (1.7) as definitions: their items (the drawers the
// flow and the rows open), the drawer titles from the flow's node ids, the sections and pills,
// and the words their backend pages name.
import { describe, expect, it } from 'vitest';
import { appPageOf } from '@/apps';
import type { PageData } from '@/apps/types';
import { createAppI18n } from '@/i18n';
import type { PanelOf } from '@/lib/panels';

const pageWith = (flow: Partial<PanelOf<'sankey'>>): PageData => {
  const panel = { kind: 'sankey', left: [], right: [], ...flow } as unknown as PanelOf<'sankey'>;
  return { panels: [panel], panel: (kind) => (kind === 'sankey' ? panel : undefined) as never };
};
const ids = (type: string) =>
  appPageOf(type)!
    .sections.flatMap((s) => ('pair' in s ? s.pair : [s]))
    .map((s) => s.id);

describe("Traefik's page", () => {
  const def = appPageOf('traefik')!;

  it('opens a service, a router or a host, and has its four blocks', () => {
    expect(Object.keys(def.items).sort()).toEqual(['host', 'router', 'service']);
    expect(ids('traefik')).toEqual(['flow', 'routers', 'causes', 'cards']);
    expect(def.jump.map((j) => j.id)).toContain('sec-routers');
  });

  it('titles a drawer as the flow names it, a router without its provider', () => {
    const page = pageWith({
      right: [{ id: 'shop-cart-8080@kubernetes', name: 'shop/cart' }] as never,
    });
    expect(def.items.service!.title!('shop-cart-8080@kubernetes', page)).toBe('shop/cart');
    expect(def.items.service!.title!('api@docker', pageWith({}))).toBe('api');
    expect(def.items.router!.title!('shop-cart@kubernetes', page)).toBe('shop-cart');
    // The common log has no host: a router stands in, and opens the host drawer.
    expect(def.items.host!.title!('router cart@file', page)).toBe('cart');
    expect(def.items.host!.title!('shop.example.com', page)).toBe('shop.example.com');
  });
});

describe("PHP-FPM's page", () => {
  const def = appPageOf('php-fpm')!;

  it('opens a pool or a script, and has its four blocks', () => {
    expect(Object.keys(def.items).sort()).toEqual(['pool', 'script']);
    expect(ids('php-fpm')).toEqual(['flow', 'slow', 'causes', 'cards']);
    expect(def.jump.map((j) => j.id)).toEqual([
      'sec-flow',
      'sec-slow',
      'sec-causes',
      'card-pools',
      'card-memory',
      'card-restarts',
    ]);
  });

  it("titles a drawer from the flow's node ids", () => {
    const page = pageWith({
      left: [
        { id: 'script index.php', name: 'index.php' },
        { id: 'url shop /checkout', name: '/checkout' },
      ] as never,
    });
    expect(def.items.pool!.title!('pool www', page)).toBe('www');
    expect(def.items.pool!.title!('www', page)).toBe('www');
    expect(def.items.script!.title!('script index.php', page)).toBe('index.php');
    // A URL of the Nginx in front opens the script drawer with its own name.
    expect(def.items.script!.title!('url shop /checkout', page)).toBe('/checkout');
    expect(def.items.script!.title!('admin/index.php', pageWith({}))).toBe('admin/index.php');
  });

  it('has the words its backend page names', () => {
    const { t, te } = createAppI18n().global;
    const P = 'integrations.php-fpm.page';
    for (const k of [
      'hero.outOfWorkers',
      'hero.nearlyOut',
      'hero.allBusyNoQueue',
      'hero.why.databaseAny',
      'hero.why.networkAny',
      'flow.unattributed',
      'setup.unattributed',
    ])
      expect(te(`${P}.${k}`), k).toBe(true);
    expect(t(`${P}.hero.outOfWorkers`, { name: 'www' })).toBe('Pool www has run out of workers.');
    expect(t('integrations.php-fpm.tabs.pool')).toBeTruthy();
    expect(t('integrations.php-fpm.tabs.script')).toBeTruthy();
  });
});

describe("Nginx's page without its logs", () => {
  it('says what the access log adds, for ingress-nginx and for eBPF', () => {
    const { t } = createAppI18n().global;
    const P = 'integrations.nginx.page.nolog';
    expect(t(`${P}.urlsIngress`)).toMatch(/^URLs come from the access log/);
    expect(t(`${P}.urlsEbpf`)).toMatch(/eBPF sees requests, not their URLs/);
    expect(t(`${P}.cards.logsWords`)).toBe('not read');
  });
});
