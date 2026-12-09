import { PNG } from "pngjs";
import { describe, expect, it } from "vite-plus/test";
import { openStore } from "../bundle/store.ts";
import { volatileRects } from "./volatile.ts";

const page = (width: number, height: number, paint: (x: number, y: number) => number) => {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = paint(x, y);
      png.data[i] = v;
      png.data[i + 1] = v;
      png.data[i + 2] = v;
      png.data[i + 3] = 255;
    }
  return PNG.sync.write(png);
};

describe("volatileRects", () => {
  it("finds nothing for identical screenshots", () => {
    expect(
      volatileRects(
        page(100, 100, () => 255),
        page(100, 100, () => 255),
      ),
    ).toEqual([]);
  });

  it("covers only the cells that changed between two shots", () => {
    const first = page(100, 100, () => 255);
    const second = page(100, 100, (x, y) => (x === 30 && y === 30 ? 0 : 255));
    expect(volatileRects(first, second)).toEqual([{ x: 24, y: 24, w: 24, h: 24 }]);
  });

  it("marks the whole page when the two shots differ in size", () => {
    expect(
      volatileRects(
        page(100, 100, () => 255),
        page(100, 140, () => 255),
      ),
    ).toEqual([{ x: 0, y: 0, w: 100, h: 140 }]);
  });
});

describe("openStore", () => {
  it("honors VD_STORE_ROOT", () => {
    process.env.VD_STORE_ROOT = "/tmp/vd-store-root-test";
    try {
      expect(openStore("/nonexistent").root).toBe("/tmp/vd-store-root-test");
    } finally {
      delete process.env.VD_STORE_ROOT;
    }
  });
});
