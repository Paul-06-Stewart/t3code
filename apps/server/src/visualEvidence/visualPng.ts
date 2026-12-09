import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

const inflate = NodeUtil.promisify(NodeZlib.inflate);

export interface PngImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, row-major, 4 bytes per pixel. */
  readonly data: Uint8Array;
}

const MAX_PNG_PIXELS = 64_000_000;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const hasPngSignature = (bytes: Uint8Array): boolean =>
  bytes.length >= 8 && SIGNATURE.every((value, index) => bytes[index] === value);

/** Reads width and height from the IHDR chunk without inflating pixels. */
export const pngSize = (bytes: Uint8Array): { width: number; height: number } | null => {
  if (!hasPngSignature(bytes) || bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width === 0 || height === 0 ? null : { width, height };
};

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const unfilter = (raw: Uint8Array, height: number, stride: number, bpp: number): Uint8Array => {
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const source = y * (stride + 1) + 1;
    const row = y * stride;
    const up = row - stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[source + x] ?? 0;
      const left = x >= bpp ? (out[row + x - bpp] ?? 0) : 0;
      const above = y > 0 ? (out[up + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= bpp ? (out[up + x - bpp] ?? 0) : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = above;
      else if (filter === 3) predicted = (left + above) >> 1;
      else if (filter === 4) predicted = paeth(left, above, upLeft);
      else if (filter !== 0) throw new Error("PNG uses an unknown row filter.");
      out[row + x] = (value + predicted) & 0xff;
    }
  }
  return out;
};

/** Decodes non-interlaced 8-bit PNGs, which is what browser screenshots are. Rejects anything else. */
export const decodePng = async (bytes: Uint8Array): Promise<PngImage> => {
  if (!hasPngSignature(bytes)) throw new Error("Not a PNG.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Uint8Array[] = [];
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const depth = body[8];
      colorType = body[9] ?? -1;
      if (depth !== 8) throw new Error("Only 8-bit PNGs are supported.");
      if (body[12] !== 0) throw new Error("Interlaced PNGs are not supported.");
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const channels = CHANNELS[colorType];
  if (channels === undefined || width === 0 || height === 0) throw new Error("Invalid PNG header.");
  if (width * height > MAX_PNG_PIXELS) throw new Error("PNG is too large.");
  const stride = width * channels;
  const raw = await inflate(Buffer.concat(idat), { maxOutputLength: height * (stride + 1) });
  if (raw.length < height * (stride + 1)) throw new Error("PNG pixel data is truncated.");
  const pixels = unfilter(raw, height, stride, channels);
  if (colorType === 6) return { width, height, data: pixels };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    const p = i * channels;
    if (colorType === 2) {
      data[o] = pixels[p] ?? 0;
      data[o + 1] = pixels[p + 1] ?? 0;
      data[o + 2] = pixels[p + 2] ?? 0;
      data[o + 3] = 255;
    } else if (colorType === 0) {
      const gray = pixels[p] ?? 0;
      data[o] = data[o + 1] = data[o + 2] = gray;
      data[o + 3] = 255;
    } else if (colorType === 4) {
      const gray = pixels[p] ?? 0;
      data[o] = data[o + 1] = data[o + 2] = gray;
      data[o + 3] = pixels[p + 1] ?? 255;
    } else {
      const index = pixels[p] ?? 0;
      if (palette === null) throw new Error("PNG palette is missing.");
      data[o] = palette[index * 3] ?? 0;
      data[o + 1] = palette[index * 3 + 1] ?? 0;
      data[o + 2] = palette[index * 3 + 2] ?? 0;
      data[o + 3] = transparency?.[index] ?? 255;
    }
  }
  return { width, height, data };
};
