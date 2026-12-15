// SPDX-License-Identifier: AGPL-3.0-only
// A status page's logo (ADR-290, slice 3): what an org uploads is never stored or served.
// The bytes say what it is (PNG or JPEG only: no SVG, no type taken from a name or header);
// the size in its header is checked before anything is decoded, so a small file that claims
// a huge picture is refused before it can take memory; then it is decoded (pure JavaScript,
// no native code), scaled into one fixed box and written again as a new PNG with nothing but
// its pixels (no text, colour profile or other chunks of the upload).
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

/** The upload's largest size. */
export const LOGO_MAX_BYTES = 256 * 1024;
/** The largest picture a header may announce: each side, and all its pixels. */
export const LOGO_MAX_SIDE = 4096;
export const LOGO_MAX_PIXELS = 4_000_000;
/** The box every logo is scaled into: twice the 48 px height and 128 px width it shows at. */
export const LOGO_BOX = { width: 256, height: 96 } as const;

export class LogoError extends Error {}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What the bytes are, whatever the upload said. */
export function sniff(buf: Buffer): 'png' | 'jpeg' | null {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  return null;
}

/** The picture's size as its header says, read without decoding anything. */
export function headerSize(buf: Buffer, kind: 'png' | 'jpeg'): { width: number; height: number } {
  if (kind === 'png') {
    // The first chunk is IHDR: length (4), type (4), width (4), height (4).
    if (buf.toString('latin1', 12, 16) !== 'IHDR') throw new LogoError('Not a readable PNG');
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new LogoError('Not a readable JPEG');
    const marker = buf[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    // Markers without a length: TEM and the restart markers.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = buf.readUInt16BE(i + 2);
    if (length < 2) throw new LogoError('Not a readable JPEG');
    const sof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (sof) {
      if (i + 9 > buf.length) break;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + length;
  }
  throw new LogoError('Not a readable JPEG');
}

interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

function decode(buf: Buffer, kind: 'png' | 'jpeg'): Rgba {
  try {
    if (kind === 'png') {
      const png = PNG.sync.read(buf, { checkCRC: true });
      return { width: png.width, height: png.height, data: png.data };
    }
    const img = jpeg.decode(buf, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: false,
      maxResolutionInMP: LOGO_MAX_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 64,
    });
    return { width: img.width, height: img.height, data: img.data };
  } catch {
    throw new LogoError(`Not a readable ${kind === 'png' ? 'PNG' : 'JPEG'}`);
  }
}

/** The size inside the box, the proportions kept: the side that limits fills it. */
export function fitInBox(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(LOGO_BOX.width / width, LOGO_BOX.height / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Each output pixel's share of every source pixel it covers, along one axis. */
function weights(from: number, to: number): { start: number; w: number[] }[] {
  const ratio = from / to;
  const out: { start: number; w: number[] }[] = [];
  for (let o = 0; o < to; o++) {
    const a = o * ratio;
    const b = Math.min(from, (o + 1) * ratio);
    const start = Math.floor(a);
    const w: number[] = [];
    for (let s = start; s < Math.ceil(b); s++) w.push(Math.min(b, s + 1) - Math.max(a, s));
    const sum = w.reduce((x, y) => x + y, 0) || 1;
    out.push({ start, w: w.map((x) => x / sum) });
  }
  return out;
}

/** Area-average scaling with premultiplied alpha, so transparent edges don't darken. */
function scale(img: Rgba, width: number, height: number): Uint8Array {
  const sw = img.width;
  const sh = img.height;
  const src = new Float32Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    const a = img.data[i * 4 + 3]! / 255;
    src[i * 4] = img.data[i * 4]! * a;
    src[i * 4 + 1] = img.data[i * 4 + 1]! * a;
    src[i * 4 + 2] = img.data[i * 4 + 2]! * a;
    src[i * 4 + 3] = img.data[i * 4 + 3]!;
  }
  const wx = weights(sw, width);
  const wy = weights(sh, height);
  // Across first (sh rows of `width`), then down.
  const mid = new Float32Array(width * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < width; x++) {
      const { start, w } = wx[x]!;
      for (let c = 0; c < 4; c++) {
        let v = 0;
        for (let k = 0; k < w.length; k++) v += src[(y * sw + start + k) * 4 + c]! * w[k]!;
        mid[(y * width + x) * 4 + c] = v;
      }
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const { start, w } = wy[y]!;
    for (let x = 0; x < width; x++) {
      const px = [0, 0, 0, 0];
      for (let k = 0; k < w.length; k++) {
        const o = ((start + k) * width + x) * 4;
        for (let c = 0; c < 4; c++) px[c]! += mid[o + c]! * w[k]!;
      }
      const a = px[3]!;
      const i = (y * width + x) * 4;
      out[i + 3] = Math.round(a);
      for (let c = 0; c < 3; c++) {
        out[i + c] = a > 0 ? Math.min(255, Math.round((px[c]! * 255) / a)) : 0;
      }
    }
  }
  return out;
}

/**
 * The logo as it is stored and served: a new PNG of the upload's pixels in the fixed box.
 * Refuses anything that isn't a PNG or JPEG by its bytes, over the size, or whose header
 * announces a picture over the limits (before decoding).
 */
export function processLogo(upload: Buffer): Buffer {
  if (upload.length > LOGO_MAX_BYTES) throw new LogoError('The logo is over 256 KB');
  const kind = sniff(upload);
  if (!kind) throw new LogoError('The logo must be a PNG or JPEG image');
  const { width, height } = headerSize(upload, kind);
  if (
    width < 1 ||
    height < 1 ||
    width > LOGO_MAX_SIDE ||
    height > LOGO_MAX_SIDE ||
    width * height > LOGO_MAX_PIXELS
  ) {
    throw new LogoError(
      `The logo is ${width} × ${height} pixels: at most ${LOGO_MAX_SIDE} a side and ${LOGO_MAX_PIXELS / 1_000_000} million in all`,
    );
  }
  const img = decode(upload, kind);
  if (img.width !== width || img.height !== height) throw new LogoError('Not a readable image');
  const size = fitInBox(width, height);
  const out = new PNG({ width: size.width, height: size.height, colorType: 6 });
  out.data = Buffer.from(scale(img, size.width, size.height));
  return PNG.sync.write(out, { colorType: 6 });
}
