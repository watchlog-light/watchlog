// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page's places (ADR-367): whole labels from the right, so a name that only looks
// like a known one never gets its name; a bucket in a known cloud is that cloud, by label only.
import { describe, expect, it } from 'vitest';
import {
  PLACE_COUNT,
  PLACE_DOMAINS,
  ownPlace,
  placeName,
  placeOf,
} from '../src/modules/egress/places.js';

const name = (d: string) => placeOf(d, 'name').name;

describe('places', () => {
  it('names what servers really use', () => {
    expect(name('api.stripe.com')).toBe('Stripe');
    expect(placeOf('api.stripe.com', 'name')).toMatchObject({
      kind: 'known',
      what: 'payments',
      icon: 'card',
      shared: false,
    });
    expect(name('smtp.postmarkapp.com')).toBe('Postmark');
    expect(name('oauth2.googleapis.com')).toBe('Google');
    expect(placeOf('oauth2.googleapis.com', 'name').what).toBe('sign_in');
    expect(name('pubsub.googleapis.com')).toBe('Google Cloud');
    expect(name('archive.ubuntu.com')).toBe('Ubuntu');
    expect(name('acme-v02.api.letsencrypt.org')).toBe('Let’s Encrypt');
    expect(name('registry-1.docker.io')).toBe('Docker Hub');
    expect(name('ingest.watchlog.io')).toBe('WatchLog');
    expect(name('API.STRIPE.COM.')).toBe('Stripe');
    expect(PLACE_COUNT).toBeGreaterThanOrEqual(80);
  });

  it('a look-alike never gets the name', () => {
    for (const d of [
      'notstripe.com',
      'stripe.com.example.net',
      'api-stripe.com',
      'stripe.com-login.example',
      'xn--strpe-6ve.com',
      'stripe.co',
      'wwwgithub.com',
      'github.com.evil.example',
    ]) {
      const p = placeOf(d, 'name');
      expect(p.kind, d).toBe('domain');
      expect(['Stripe', 'GitHub'], d).not.toContain(p.name);
    }
    expect(name('stripe.com.example.net')).toBe('example.net');
    expect(name('files.cdn-sync.example')).toBe('cdn-sync.example');
  });

  it("Amazon's names say the service by position", () => {
    for (const d of [
      's3.amazonaws.com',
      's3.eu-central-1.amazonaws.com',
      'backups.s3.eu-central-1.amazonaws.com',
      'my.dotted.bucket.s3.us-gov-west-1.amazonaws.com',
      'b.s3.dualstack.eu-west-1.amazonaws.com',
      's3-eu-west-1.amazonaws.com',
      'b.s3-accelerate.amazonaws.com',
      's3.cn-north-1.amazonaws.com.cn',
    ])
      expect(placeOf(d, 'name'), d).toMatchObject({ name: 'Amazon S3', shared: true });
    expect(name('123456789012.dkr.ecr.eu-central-1.amazonaws.com')).toBe('Amazon ECR');
    expect(name('email-smtp.eu-west-1.amazonaws.com')).toBe('Amazon SES');
    // `s3` as somebody's own label further left isn't storage.
    expect(name('s3.abc123.execute-api.eu-west-1.amazonaws.com')).toBe('Amazon Web Services');
    expect(name('s3.amazonaws.com.evil.example')).toBe('evil.example');
  });

  it('where strangers publish, it says so, and two strangers are two places', () => {
    for (const d of [
      'x.cloudfront.net',
      'x.github.io',
      'x.workers.dev',
      'x.blob.core.windows.net',
      'x.ngrok.io',
      'hooks.slack.com',
    ])
      expect(placeOf(d, 'name').shared, d).toBe(true);
    const a = placeOf('one.duckdns.org', 'name');
    const b = placeOf('two.duckdns.org', 'name');
    expect(a.key).not.toBe(b.key);
    expect(a.shared).toBe(true);
    expect(placeOf('shop.example.co.uk', 'name')).toMatchObject({
      name: 'example.co.uk',
      shared: false,
    });
  });

  it('a raw network has no name, except resolvers known by address', () => {
    expect(placeOf('203.0.113.0/24', 'public_network')).toMatchObject({
      kind: 'network',
      name: '203.0.113.0/24',
      icon: 'q',
    });
    expect(name('1.1.1.1')).not.toBe('Cloudflare DNS'); // a name made of digits isn't the network
    expect(placeOf('8.8.8.0/24', 'public_network')).toMatchObject({
      name: 'Google DNS',
      what: 'dns',
    });
    expect(placeOf('2606:4700:4700::/48', 'public_network').name).toBe('Cloudflare DNS');
    expect(placeOf('Internet', 'internet').kind).toBe('internet');
    expect(placeName('203.0.113.0/24', 'public_network')).toBeNull();
  });

  it("Telegram's own networks are Telegram, as far as its published list goes and no further", () => {
    for (const n of [
      '91.108.56.0/24',
      '91.108.59.0/24',
      '91.108.4.0/24',
      '91.108.8.0/24',
      '91.108.12.0/24',
      '91.108.16.0/24',
      '91.108.20.0/24',
      '91.108.23.0/24',
      '149.154.160.0/24',
      '149.154.175.0/24',
      '91.105.192.0/24',
      '91.105.193.0/24',
      '185.76.151.0/24',
      '2001:b28:f23d::/48',
      '2001:b28:f23f::/48',
      '2001:67c:4e8::/48',
      '2001:b28:f23c::/48',
      '2a0a:f280::/48',
      '2a0a:f280:17::/48',
    ])
      expect(placeOf(n, 'public_network'), n).toMatchObject({
        kind: 'known',
        name: 'Telegram',
        what: 'messages',
        // A name only: anybody can have a bot there, so the exact network is what is asked about.
        shared: true,
      });
    // The same place as its names.
    expect(placeOf('91.108.56.0/24', 'public_network').key).toBe(
      placeOf('api.telegram.org', 'name').key,
    );
    for (const n of [
      '91.108.60.0/24',
      '91.108.24.0/24',
      '91.108.0.0/24',
      '149.154.159.0/24',
      '149.154.176.0/24',
      '91.105.194.0/24',
      '185.76.150.0/24',
      '2001:b28:f23e::/48',
      '2a0a:f281::/48',
    ])
      expect(placeOf(n, 'public_network').kind, n).toBe('network');
    // Only what an agent can name: a whole /24 or /48.
    expect(placeOf('91.108.0.0/16', 'public_network').kind).toBe('network');
    expect(placeName('api.stripe.com', 'name')).toBe('Stripe');
  });

  it('his own server, by port', () => {
    expect(ownPlace(22, true)).toMatchObject({ key: 'own:ssh', kind: 'own', icon: 'home' });
    expect(ownPlace(443, true).key).toBe(ownPlace(80, true).key);
    expect(ownPlace(9999, false)).toMatchObject({ key: 'ownnet:9999', kind: 'own_network' });
    expect(ownPlace(22, true).key).not.toBe(ownPlace(22, false).key);
  });

  it('every domain of the list is a clean name that leads to one place', () => {
    for (const d of PLACE_DOMAINS) {
      expect(d, d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      expect(placeOf(d, 'name').kind, d).toBe('known');
    }
  });
});
