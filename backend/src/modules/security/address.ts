// SPDX-License-Identifier: AGPL-3.0-only
// The address somebody logged in from (SPEC §4.20, ADR-353): whether it is a stranger's, and the
// network it is known by. A home or a phone gets another address of the same provider every few
// days, so what is known as normal is the network, never the address.
import { BlockList, isIPv4, isIPv6 } from 'node:net';

/** Networks nobody outside can come from: private, shared, link-local and loopback ones. */
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6');

/** An IPv4 address written as an IPv6 one ("::ffff:203.0.113.9") is that address. */
const plain = (address: string) => address.replace(/^::ffff:(?=\d+\.)/i, '');

/** Whether an address belongs to the internet. */
export function isPublicAddress(address: string): boolean {
  const a = plain(address);
  if (isIPv4(a)) return !PRIVATE.check(a, 'ipv4');
  return isIPv6(a) && !PRIVATE.check(a, 'ipv6');
}

/** The machine itself: a tunnel's end, or a program on it. */
export const isLoopback = (address: string) => /^(127\.|::1$)/.test(plain(address));

/** The network an address is known by: the /16 of an IPv4 address, the /32 of an IPv6 one. */
export function networkOf(address: string): string {
  const a = plain(address);
  if (isIPv4(a)) return `${a.split('.').slice(0, 2).join('.')}.0.0/16`;
  const [head = '', tail] = a.toLowerCase().split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups =
    tail === undefined
      ? first
      : [
          ...first,
          ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0'),
          ...last,
        ];
  const group = (i: number) => (groups[i] ?? '0').replace(/^0+(?=.)/, '');
  return `${group(0)}:${group(1)}::/32`;
}

/** An address as a page for everybody may show it: its last part left out. */
export function shortAddress(address: string): string {
  const a = plain(address);
  if (isIPv4(a)) return `${a.split('.').slice(0, 3).join('.')}.x`;
  return `${networkOf(a).replace('::/32', '')}:x`;
}
