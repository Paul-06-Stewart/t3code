import { PNG } from "pngjs";

export interface VolatileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const CELL = 24;

/** Regions where two screenshots of the same page differ, as horizontal runs of 24px cells. */
export function volatileRects(first: Buffer, second: Buffer): VolatileRect[] {
  const a = PNG.sync.read(first);
  const b = PNG.sync.read(second);
  if (a.width !== b.width || a.height !== b.height)
    return [{ x: 0, y: 0, w: Math.max(a.width, b.width), h: Math.max(a.height, b.height) }];
  const cols = Math.ceil(a.width / CELL);
  const rows = Math.ceil(a.height / CELL);
  const dirty = new Uint8Array(cols * rows);
  for (let y = 0; y < a.height; y++) {
    const rowStart = y * a.width * 4;
    for (let x = 0; x < a.width; x++) {
      const i = rowStart + x * 4;
      if (
        a.data[i] !== b.data[i] ||
        a.data[i + 1] !== b.data[i + 1] ||
        a.data[i + 2] !== b.data[i + 2] ||
        a.data[i + 3] !== b.data[i + 3]
      )
        dirty[Math.floor(y / CELL) * cols + Math.floor(x / CELL)] = 1;
    }
  }
  const rects: VolatileRect[] = [];
  for (let row = 0; row < rows; row++) {
    let col = 0;
    while (col < cols) {
      if (!dirty[row * cols + col]) {
        col++;
        continue;
      }
      const start = col;
      while (col < cols && dirty[row * cols + col]) col++;
      rects.push({
        x: start * CELL,
        y: row * CELL,
        w: Math.min(col * CELL, a.width) - start * CELL,
        h: Math.min((row + 1) * CELL, a.height) - row * CELL,
      });
    }
  }
  return rects;
}
