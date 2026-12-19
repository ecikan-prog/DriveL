import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

type PngImage = {
  width: number;
  height: number;
  pixels: Uint8Array;
};

function readPng(filePath: string): PngImage {
  const data = fs.readFileSync(filePath);
  expect(data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
    true,
  );

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];

  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.subarray(offset + 4, offset + 8).toString("ascii");
    const chunk = data.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      colorType = chunk[9];
    } else if (type === "IDAT") {
      idat.push(chunk);
    } else if (type === "IEND") {
      break;
    }
  }

  expect(colorType).toBe(6);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const pixels = new Uint8Array(width * height * bpp);
  let rawOffset = 0;
  let prev = Buffer.alloc(stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawOffset];
    rawOffset += 1;
    const row = Buffer.from(raw.subarray(rawOffset, rawOffset + stride));
    rawOffset += stride;

    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev[x];
      const upLeft = x >= bpp ? prev[x - bpp] : 0;
      if (filter === 1) row[x] = (row[x] + left) & 255;
      else if (filter === 2) row[x] = (row[x] + up) & 255;
      else if (filter === 3) row[x] = (row[x] + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) row[x] = (row[x] + paeth(left, up, upLeft)) & 255;
      else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter ${filter} in ${filePath}`);
      }
    }

    pixels.set(row, y * stride);
    prev = row;
  }

  return { width, height, pixels };
}

function pixel(image: PngImage, x: number, y: number) {
  const i = (y * image.width + x) * 4;
  return {
    r: image.pixels[i],
    g: image.pixels[i + 1],
    b: image.pixels[i + 2],
    a: image.pixels[i + 3],
  };
}

describe("Android-only layout, icon, and splash fixes", () => {
  it("keeps iOS splash and icon assets unchanged", () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "app.json"), "utf8"),
    );

    expect(appJson.expo.icon).toBe("./assets/images/icon.png");
    expect(appJson.expo.splash.image).toBe("./assets/images/splash-icon.png");
    expect(appJson.expo.plugins[1][1].ios.image).toBe(
      "./assets/images/splash-icon.png",
    );
    expect(fs.existsSync(path.join(ROOT, "assets/images/icon.png"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "assets/images/splash-icon.png"))).toBe(
      true,
    );
  });

  it("points Android splash at a transparent asset with no olive fringe", () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "app.json"), "utf8"),
    );

    expect(appJson.expo.android.splash.image).toBe(
      "./assets/images/splash-icon-android.png",
    );
    expect(appJson.expo.plugins[1][1].android.image).toBe(
      "./assets/images/splash-icon-android.png",
    );

    const splash = readPng(
      path.join(ROOT, "assets/images/splash-icon-android.png"),
    );
    const corners = [
      pixel(splash, 0, 0),
      pixel(splash, splash.width - 1, 0),
      pixel(splash, 0, splash.height - 1),
      pixel(splash, splash.width - 1, splash.height - 1),
    ];
    for (const corner of corners) {
      expect(corner.a).toBe(0);
    }

    let olive = 0;
    for (let y = 0; y < splash.height; y += 1) {
      for (let x = 0; x < splash.width; x += 1) {
        const { r, g, b, a } = pixel(splash, x, y);
        if (a < 16) continue;
        const yellowish = r > 70 && g > 60 && b < 50;
        if (yellowish) olive += 1;
      }
    }
    expect(olive).toBe(0);
  });

  it("keeps the Android adaptive foreground inside the 66% safe zone", () => {
    const foreground = readPng(
      path.join(ROOT, "assets/images/android-icon-foreground.png"),
    );
    expect(pixel(foreground, 0, 0).a).toBe(0);

    let minX = foreground.width;
    let minY = foreground.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < foreground.height; y += 1) {
      for (let x = 0; x < foreground.width; x += 1) {
        if (pixel(foreground, x, y).a < 16) continue;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }

    const contentW = (maxX - minX + 1) / foreground.width;
    const contentH = (maxY - minY + 1) / foreground.height;
    expect(contentW).toBeLessThanOrEqual(0.5);
    expect(contentH).toBeLessThanOrEqual(0.5);
    expect(minX / foreground.width).toBeGreaterThanOrEqual(0.25);
    expect(minY / foreground.height).toBeGreaterThanOrEqual(0.25);
  });

  it("applies Android safe-area fallbacks without changing iOS inset math", () => {
    const screenContainer = fs.readFileSync(
      path.join(ROOT, "components/screen-container.tsx"),
      "utf8",
    );
    const login = fs.readFileSync(path.join(ROOT, "app/login.tsx"), "utf8");
    const register = fs.readFileSync(path.join(ROOT, "app/register.tsx"), "utf8");
    const legal = fs.readFileSync(
      path.join(ROOT, "components/legal-page-layout.tsx"),
      "utf8",
    );

    expect(screenContainer).toContain('Platform.OS !== "android"');
    expect(screenContainer).toContain("StatusBar.currentHeight");
    expect(screenContainer).toContain("androidSafeBottom");
    expect(login).toContain("androidSafeBottom");
    expect(register).toContain("androidSafeBottom");
    expect(legal).toContain("androidSafeBottom");
  });
});
