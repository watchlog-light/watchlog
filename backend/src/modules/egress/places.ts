// SPDX-License-Identifier: AGPL-3.0-only
// The places of the Egress page (ADR-367): a destination as a name a person knows. A label
// only: a place's name never makes a destination known or expected, and nothing here is read by
// the rules that decide "new" or send a message. An attacker rents the same clouds as everybody.
//   - The fixed list below, matched by whole labels from the right of the DNS name
//     (`api.stripe.com` is Stripe; `notstripe.com` and `stripe.com.example.net` aren't).
//   - Any other name: its registrable domain (Public Suffix List, private part included, so two
//     strangers under one `duckdns.org` are two places).
//   - A raw network has no name, except the DNS resolvers known by their address and the networks
//     Telegram publishes as its own.
//   - One of the servers' own addresses is "your server", by port; the agent says so (ADR-369).
import { BlockList, isIP } from 'node:net';
import { getDomain } from 'tldts';
import type { DestinationClass } from './inventory.js';

/** What a place is for, in two or three words (the page's `egress.what.*`). */
export type PlaceWhat =
  | 'ai'
  | 'apps'
  | 'certificates'
  | 'chat'
  | 'cloud'
  | 'code'
  | 'delivery'
  | 'dns'
  | 'domains'
  | 'email'
  | 'images'
  | 'maps'
  | 'messages'
  | 'metadata'
  | 'monitoring'
  | 'packages'
  | 'payments'
  | 'search'
  | 'sign_in'
  | 'storage'
  | 'tunnel'
  | 'updates';

export type PlaceIcon =
  | 'card'
  | 'msg'
  | 'mail'
  | 'box'
  | 'store'
  | 'key'
  | 'code'
  | 'up'
  | 'pulse'
  | 'q'
  | 'home'
  | 'globe';

export type PlaceKind =
  /** On the fixed list. */
  | 'known'
  /** Any other name, by its registrable domain. */
  | 'domain'
  /** A raw public network: no name, only an address. */
  | 'network'
  /** One of his own servers' exact addresses. */
  | 'own'
  /** The network one of his servers' public addresses is in; not proof. */
  | 'own_network'
  /** Beyond the agent's 50 destinations per source. */
  | 'internet';

export interface Place {
  /** Stable: the same place has the same key from one minute and one release to the next. */
  key: string;
  kind: PlaceKind;
  /** "Stripe", "cdn-sync.example", "203.0.113.0/24". For `own` the page makes it from the port. */
  name: string;
  what: PlaceWhat | null;
  icon: PlaceIcon;
  /** Anybody can publish under this name (a bucket, a page, a tunnel): the exact name matters. */
  shared: boolean;
}

const ICON: Record<PlaceWhat, PlaceIcon> = {
  ai: 'msg',
  apps: 'globe',
  certificates: 'key',
  chat: 'msg',
  cloud: 'globe',
  code: 'code',
  delivery: 'globe',
  dns: 'globe',
  domains: 'globe',
  email: 'mail',
  images: 'box',
  maps: 'globe',
  messages: 'msg',
  metadata: 'globe',
  monitoring: 'pulse',
  packages: 'box',
  payments: 'card',
  search: 'globe',
  sign_in: 'key',
  storage: 'store',
  tunnel: 'globe',
  updates: 'up',
};

type Entry = [name: string, what: PlaceWhat, domains: string, shared?: 'shared'];

/**
 * The list: a place, what it is, and its domains (space-separated). The longest domain wins, so
 * `oauth2.googleapis.com` is Google sign-in and any other `googleapis.com` is Google Cloud.
 * 'shared': strangers can publish there.
 */
const LIST: Entry[] = [
  // Payments
  ['Stripe', 'payments', 'stripe.com stripe.network'],
  ['PayPal', 'payments', 'paypal.com paypalobjects.com braintreegateway.com braintree-api.com'],
  ['Adyen', 'payments', 'adyen.com adyenpayments.com'],
  ['Mollie', 'payments', 'mollie.com'],
  ['Klarna', 'payments', 'klarna.com'],
  ['Square', 'payments', 'squareup.com'],
  ['Paddle', 'payments', 'paddle.com'],
  ['Razorpay', 'payments', 'razorpay.com'],
  // Email
  ['Postmark', 'email', 'postmarkapp.com'],
  ['SendGrid', 'email', 'sendgrid.net sendgrid.com'],
  ['Mailgun', 'email', 'mailgun.org mailgun.net mailgun.com'],
  ['Mailjet', 'email', 'mailjet.com'],
  ['Brevo', 'email', 'brevo.com sendinblue.com smtp-relay.brevo.com'],
  ['Resend', 'email', 'resend.com'],
  ['Mailchimp', 'email', 'mailchimp.com mandrillapp.com'],
  [
    'Gmail',
    'email',
    'smtp.gmail.com imap.gmail.com gmail-smtp-in.l.google.com smtp-relay.gmail.com',
  ],
  [
    'Microsoft 365',
    'email',
    'smtp.office365.com outlook.office365.com mail.protection.outlook.com',
  ],
  ['Zoho Mail', 'email', 'smtp.zoho.com smtp.zoho.eu imap.zoho.com imap.zoho.eu'],
  // Messages
  ['Telegram', 'messages', 'telegram.org t.me', 'shared'],
  ['Slack', 'messages', 'slack.com', 'shared'],
  ['Discord', 'messages', 'discord.com discordapp.com discord.gg', 'shared'],
  ['WhatsApp', 'messages', 'whatsapp.com whatsapp.net graph.facebook.com'],
  ['Twilio', 'messages', 'twilio.com'],
  ['Vonage', 'messages', 'nexmo.com vonage.com'],
  ['Firebase messages', 'messages', 'fcm.googleapis.com mtalk.google.com'],
  ['Apple push', 'messages', 'push.apple.com'],
  ['Pushover', 'messages', 'pushover.net'],
  ['ntfy', 'messages', 'ntfy.sh', 'shared'],
  // Storage
  ['Backblaze B2', 'storage', 'backblazeb2.com backblaze.com', 'shared'],
  ['Cloudflare R2', 'storage', 'r2.cloudflarestorage.com r2.dev', 'shared'],
  ['Google Cloud Storage', 'storage', 'storage.googleapis.com storage.cloud.google.com', 'shared'],
  [
    'Azure Storage',
    'storage',
    'blob.core.windows.net file.core.windows.net dfs.core.windows.net',
    'shared',
  ],
  ['DigitalOcean Spaces', 'storage', 'digitaloceanspaces.com', 'shared'],
  ['Hetzner Storage', 'storage', 'your-objectstorage.com your-storagebox.de', 'shared'],
  ['Wasabi', 'storage', 'wasabisys.com', 'shared'],
  ['Scaleway Storage', 'storage', 'scw.cloud', 'shared'],
  ['Dropbox', 'storage', 'dropbox.com dropboxapi.com dropboxusercontent.com', 'shared'],
  ['Google Drive', 'storage', 'drive.google.com drive.usercontent.google.com', 'shared'],
  // Clouds
  [
    'Amazon Web Services',
    'cloud',
    'amazonaws.com amazonaws.com.cn aws.amazon.com api.aws on.aws awsapps.com',
    'shared',
  ],
  [
    'Google Cloud',
    'cloud',
    'googleapis.com cloud.google.com run.app appspot.com cloudfunctions.net googleusercontent.com',
    'shared',
  ],
  [
    'Microsoft Azure',
    'cloud',
    'azure.com windows.net azurewebsites.net cloudapp.net azure-api.net',
    'shared',
  ],
  ['Hetzner', 'cloud', 'hetzner.com hetzner.cloud hetzner.de'],
  ['DigitalOcean', 'cloud', 'digitalocean.com ondigitalocean.app', 'shared'],
  ['OVHcloud', 'cloud', 'ovh.net ovh.com ovhcloud.com'],
  ['Cloudflare', 'cloud', 'cloudflare.com cloudflareaccess.com'],
  ['Cloudflare Workers', 'apps', 'workers.dev pages.dev', 'shared'],
  ['Heroku', 'apps', 'heroku.com herokuapp.com', 'shared'],
  ['Vercel', 'apps', 'vercel.com vercel.app', 'shared'],
  ['Netlify', 'apps', 'netlify.com netlify.app', 'shared'],
  ['Fly.io', 'apps', 'fly.io fly.dev', 'shared'],
  ['Render', 'apps', 'render.com onrender.com', 'shared'],
  ['Supabase', 'apps', 'supabase.co supabase.com', 'shared'],
  ['Firebase', 'apps', 'firebaseio.com firebaseapp.com web.app', 'shared'],
  // Delivery networks
  ['Amazon CloudFront', 'delivery', 'cloudfront.net', 'shared'],
  ['Fastly', 'delivery', 'fastly.net fastly.com fastlylb.net', 'shared'],
  [
    'Akamai',
    'delivery',
    'akamai.net akamaiedge.net akamaized.net edgekey.net edgesuite.net',
    'shared',
  ],
  ['jsDelivr', 'delivery', 'jsdelivr.net', 'shared'],
  ['cdnjs', 'delivery', 'cdnjs.cloudflare.com'],
  ['UNPKG', 'delivery', 'unpkg.com', 'shared'],
  ['Bunny', 'delivery', 'b-cdn.net bunnycdn.com', 'shared'],
  // Tunnels
  [
    'ngrok',
    'tunnel',
    'ngrok.com ngrok.io ngrok.app ngrok-free.app ngrok.dev ngrok-free.dev',
    'shared',
  ],
  ['Cloudflare Tunnel', 'tunnel', 'trycloudflare.com argotunnel.com', 'shared'],
  ['Tailscale', 'tunnel', 'tailscale.com tailscale.io ts.net'],
  // Code and packages
  ['GitHub', 'code', 'github.com githubusercontent.com githubassets.com github.dev', 'shared'],
  ['GitHub Pages', 'apps', 'github.io', 'shared'],
  ['GitLab', 'code', 'gitlab.com gitlab.io', 'shared'],
  ['Bitbucket', 'code', 'bitbucket.org', 'shared'],
  ['npm', 'packages', 'npmjs.org npmjs.com'],
  ['Yarn', 'packages', 'yarnpkg.com'],
  ['PyPI', 'packages', 'pypi.org pythonhosted.org'],
  ['RubyGems', 'packages', 'rubygems.org'],
  ['Packagist', 'packages', 'packagist.org'],
  ['Maven Central', 'packages', 'maven.org maven.apache.org'],
  ['Go modules', 'packages', 'proxy.golang.org sum.golang.org golang.org go.dev'],
  ['crates.io', 'packages', 'crates.io'],
  ['NuGet', 'packages', 'nuget.org'],
  ['Node.js', 'packages', 'nodejs.org'],
  ['Composer', 'packages', 'getcomposer.org'],
  ['WordPress', 'packages', 'wordpress.org w.org'],
  // Container images
  ['Docker Hub', 'images', 'docker.io docker.com', 'shared'],
  ['GitHub Packages', 'images', 'ghcr.io pkg.github.com', 'shared'],
  ['Quay', 'images', 'quay.io', 'shared'],
  ['Google images', 'images', 'gcr.io pkg.dev', 'shared'],
  ['Kubernetes images', 'images', 'registry.k8s.io k8s.gcr.io'],
  ['Microsoft images', 'images', 'mcr.microsoft.com azurecr.io', 'shared'],
  ['GitLab images', 'images', 'registry.gitlab.com', 'shared'],
  // Distributions
  ['Ubuntu', 'updates', 'ubuntu.com canonical.com launchpad.net'],
  ['Snap Store', 'updates', 'snapcraft.io snapcraftcontent.com'],
  ['Debian', 'updates', 'debian.org'],
  ['Red Hat', 'updates', 'redhat.com'],
  ['Fedora', 'updates', 'fedoraproject.org'],
  ['CentOS', 'updates', 'centos.org'],
  ['Rocky Linux', 'updates', 'rockylinux.org'],
  ['AlmaLinux', 'updates', 'almalinux.org'],
  ['openSUSE', 'updates', 'opensuse.org suse.com'],
  ['Alpine Linux', 'updates', 'alpinelinux.org'],
  ['Arch Linux', 'updates', 'archlinux.org'],
  ['Firmware updates', 'updates', 'fwupd.org'],
  ['PostgreSQL packages', 'updates', 'postgresql.org'],
  // Certificates
  ['Let’s Encrypt', 'certificates', 'letsencrypt.org lencr.org'],
  ['ZeroSSL', 'certificates', 'zerossl.com'],
  ['DigiCert', 'certificates', 'digicert.com'],
  ['Google Trust Services', 'certificates', 'pki.goog'],
  ['Sectigo', 'certificates', 'sectigo.com'],
  // Sign-in
  ['Google', 'sign_in', 'oauth2.googleapis.com accounts.google.com openidconnect.googleapis.com'],
  ['Microsoft sign-in', 'sign_in', 'login.microsoftonline.com login.live.com'],
  ['Apple sign-in', 'sign_in', 'appleid.apple.com'],
  ['Auth0', 'sign_in', 'auth0.com'],
  ['Okta', 'sign_in', 'okta.com oktapreview.com'],
  ['Clerk', 'sign_in', 'clerk.com clerk.dev clerk.accounts.dev'],
  ['Cloudflare Turnstile', 'sign_in', 'challenges.cloudflare.com'],
  // Monitoring
  ['WatchLog', 'monitoring', 'watchlog.io'],
  ['Datadog', 'monitoring', 'datadoghq.com datadoghq.eu'],
  ['New Relic', 'monitoring', 'newrelic.com nr-data.net'],
  ['Sentry', 'monitoring', 'sentry.io'],
  ['Grafana Cloud', 'monitoring', 'grafana.net grafana.com'],
  ['Better Stack', 'monitoring', 'betterstack.com betterstackdata.com logtail.com'],
  ['PagerDuty', 'monitoring', 'pagerduty.com'],
  ['Opsgenie', 'monitoring', 'opsgenie.com'],
  ['Honeycomb', 'monitoring', 'honeycomb.io'],
  ['Elastic Cloud', 'monitoring', 'elastic-cloud.com elastic.co'],
  ['Healthchecks.io', 'monitoring', 'hc-ping.com healthchecks.io'],
  ['UptimeRobot', 'monitoring', 'uptimerobot.com'],
  ['PostHog', 'monitoring', 'posthog.com'],
  ['Google Analytics', 'monitoring', 'google-analytics.com'],
  // AI
  ['OpenAI', 'ai', 'openai.com openai.azure.com'],
  ['Anthropic', 'ai', 'anthropic.com claude.ai'],
  ['Google Gemini', 'ai', 'generativelanguage.googleapis.com aiplatform.googleapis.com'],
  ['Mistral', 'ai', 'mistral.ai'],
  ['Hugging Face', 'ai', 'huggingface.co hf.co', 'shared'],
  ['Cohere', 'ai', 'cohere.ai cohere.com'],
  ['Groq', 'ai', 'groq.com'],
  ['OpenRouter', 'ai', 'openrouter.ai'],
  ['DeepL', 'ai', 'deepl.com'],
  // DNS and time by name
  ['Cloudflare DNS', 'dns', 'one.one.one.one cloudflare-dns.com'],
  ['Google DNS', 'dns', 'dns.google'],
  ['Quad9', 'dns', 'quad9.net'],
  ['Time servers', 'dns', 'pool.ntp.org ntp.org time.cloudflare.com time.google.com'],
  ['DNS root and registries', 'domains', 'iana.org verisign-grs.com'],
  // The rest servers really use
  ['Google Maps', 'maps', 'maps.googleapis.com'],
  ['Algolia', 'search', 'algolia.net algolianet.com algolia.com'],
  ['MaxMind', 'maps', 'maxmind.com'],
  ['HashiCorp', 'packages', 'hashicorp.com'],
  ['Kubernetes', 'packages', 'k8s.io kubernetes.io'],
  ['Helm charts', 'packages', 'helm.sh artifacthub.io'],
  ['Google', 'search', 'google.com gstatic.com'],
  ['Apple', 'apps', 'apple.com icloud.com'],
  ['Microsoft', 'updates', 'microsoft.com'],
  ['Notion', 'apps', 'notion.com notion.so'],
  ['HubSpot', 'apps', 'hubspot.com hubapi.com'],
  ['Shopify', 'apps', 'shopify.com myshopify.com'],
  ['Airtable', 'apps', 'airtable.com'],
  ['Zapier', 'apps', 'zapier.com'],
];

const BY_DOMAIN = new Map<string, Entry>();
for (const e of LIST) for (const d of e[2].split(' ')) BY_DOMAIN.set(d, e);

/** How many places the list names, and how many domains lead to them (tests, docs). */
export const PLACE_COUNT = new Set(LIST.map((e) => e[0])).size;
export const PLACE_DOMAINS: readonly string[] = [...BY_DOMAIN.keys()];

/** DNS resolvers whose whole network is theirs: the only raw networks that get a name. */
const RESOLVERS: Record<string, string> = {
  '1.1.1.0/24': 'Cloudflare DNS',
  '1.0.0.0/24': 'Cloudflare DNS',
  '2606:4700:4700::/48': 'Cloudflare DNS',
  '8.8.8.0/24': 'Google DNS',
  '8.8.4.0/24': 'Google DNS',
  '2001:4860:4860::/48': 'Google DNS',
  '9.9.9.0/24': 'Quad9',
  '149.112.112.0/24': 'Quad9',
  '2620:fe::/48': 'Quad9',
  '208.67.222.0/24': 'OpenDNS',
  '208.67.220.0/24': 'OpenDNS',
};

/**
 * Telegram's own networks, as it publishes them (https://core.telegram.org/resources/cidr.txt, read
 * 2 January 2027). Its bots are called by address often enough that the network is all there is.
 */
export const TELEGRAM_NETWORKS = [
  '91.108.56.0/22',
  '91.108.4.0/22',
  '91.108.8.0/22',
  '91.108.16.0/22',
  '91.108.12.0/22',
  '149.154.160.0/20',
  '91.105.192.0/23',
  '91.108.20.0/22',
  '185.76.151.0/24',
  '2001:b28:f23d::/48',
  '2001:b28:f23f::/48',
  '2001:67c:4e8::/48',
  '2001:b28:f23c::/48',
  '2a0a:f280::/32',
] as const;
const TELEGRAM = new BlockList();
for (const n of TELEGRAM_NETWORKS) {
  const [address, bits] = n.split('/') as [string, string];
  TELEGRAM.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}
/** A `/24` or `/48`, the only networks an agent names, lies inside one of them or outside all. */
function isTelegram(network: string): boolean {
  const [address = '', bits] = network.split('/');
  const v = isIP(address);
  return (
    ((v === 4 && bits === '24') || (v === 6 && bits === '48')) &&
    TELEGRAM.check(address, v === 4 ? 'ipv4' : 'ipv6')
  );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const named = (name: string, what: PlaceWhat, shared: boolean): Place => ({
  key: `p:${slug(name)}-${what}`,
  kind: 'known',
  name,
  what,
  icon: ICON[what],
  shared,
});

const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

/**
 * Amazon's names say the service by position, from the right: `[bucket.]s3[.dualstack][.region]`
 * or the old `s3-region`, and `<account>.dkr.ecr.<region>`. A bucket called `s3` doesn't count.
 */
function amazon(labels: string[], cn: boolean): Place | null {
  const rest = labels.slice(0, cn ? -3 : -2);
  let last = rest.pop();
  if (last && REGION.test(last)) last = rest.pop();
  if (last === 'dualstack') last = rest.pop();
  if (last && (last === 's3' || /^s3-/.test(last))) return named('Amazon S3', 'storage', true);
  if (last === 'ecr') return named('Amazon ECR', 'images', true);
  if (last === 'email' || last === 'email-smtp') return named('Amazon SES', 'email', false);
  return null;
}

/** The fixed list's entry for a name: the longest domain that is it or a parent, label by label. */
function listed(name: string): Place | null {
  const labels = name.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const e = BY_DOMAIN.get(labels.slice(i).join('.'));
    if (!e) continue;
    const suffix = labels.slice(i).join('.');
    if (suffix === 'amazonaws.com' || suffix === 'amazonaws.com.cn') {
      const a = amazon(labels, suffix.endsWith('.cn'));
      if (a) return a;
    }
    return named(e[0], e[1], e[3] === 'shared');
  }
  return null;
}

/** One of his own servers' address, by what answers on the port there. */
export type OwnPort =
  'ssh' | 'web' | 'postgresql' | 'mysql' | 'redis' | 'mongodb' | 'email' | 'dns' | 'port';
const OWN_PORTS: Record<number, OwnPort> = {
  22: 'ssh',
  25: 'email',
  53: 'dns',
  80: 'web',
  443: 'web',
  465: 'email',
  587: 'email',
  993: 'email',
  3306: 'mysql',
  5432: 'postgresql',
  6379: 'redis',
  8080: 'web',
  8443: 'web',
  27017: 'mongodb',
};
export const ownPort = (port: number): OwnPort => OWN_PORTS[port] ?? 'port';

/** His server, or its network: one place per kind of port ("Your server, SSH"). */
export function ownPlace(port: number, exact: boolean): Place {
  const p = ownPort(port);
  return {
    key: `${exact ? 'own' : 'ownnet'}:${p === 'port' ? port : p}`,
    kind: exact ? 'own' : 'own_network',
    name: '',
    what: null,
    icon: 'home',
    shared: false,
  };
}

/** The place of a destination as the inventory holds it. */
export function placeOf(destination: string, cls: DestinationClass | string): Place {
  if (cls === 'internet')
    return { key: 'internet', kind: 'internet', name: '', what: null, icon: 'globe', shared: true };
  if (cls === 'public_network' || cls === 'private_network') {
    const r = RESOLVERS[destination];
    if (r) return named(r, 'dns', false);
    // The same place as its names: anybody may have a bot there, so the exact network matters.
    if (isTelegram(destination)) return named('Telegram', 'messages', true);
    return {
      key: `n:${destination}`,
      kind: 'network',
      name: destination,
      what: null,
      icon: 'q',
      shared: false,
    };
  }
  const name = destination.toLowerCase().replace(/\.$/, '');
  const known = listed(name);
  if (known) return known;
  // The registrable domain; a name the list of suffixes can't cut stands for itself.
  const domain = getDomain(name, { allowPrivateDomains: true, validateHostname: false }) ?? name;
  return {
    key: `d:${domain}`,
    kind: 'domain',
    name: domain,
    what: null,
    icon: 'q',
    shared: domain !== getDomain(name, { validateHostname: false }),
  };
}

/** "Stripe", "cdn-sync.example": the place's name as one text, for the MCP tools and the mail. */
export function placeName(destination: string, cls: DestinationClass | string): string | null {
  const p = placeOf(destination, cls);
  return p.kind === 'known' || p.kind === 'domain' ? p.name : null;
}
