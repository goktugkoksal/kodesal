import { describe, expect, it } from "vitest";

import { qrBitmap } from "./qr.js";

/** The colour of a pixel, counted from the top left, as 0 (black) or 255 (white). */
function pixel(bitmap: Buffer, x: number, y: number): number {
  const side = bitmap.readInt32LE(18);
  const row = Math.ceil((side * 3) / 4) * 4;
  return bitmap[bitmap.readUInt32LE(10) + (side - 1 - y) * row + x * 3];
}

describe("the QR code of the onboarding link", () => {
  const link = "https://playmeter.io/sell/aws-t4-stockholm#Zq3x7Yb2Qe9LmN4pR8sT1uV6wX0yA5cD";
  const bitmap = qrBitmap(link);
  const side = bitmap.readInt32LE(18);

  it("is a square 24-bit bitmap Windows can show", () => {
    expect(bitmap.toString("ascii", 0, 2)).toBe("BM");
    expect(bitmap.readUInt32LE(2)).toBe(bitmap.length);
    expect(bitmap.readInt32LE(22)).toBe(side);
    expect(bitmap.readUInt16LE(28)).toBe(24);
    // Modules of four pixels, four modules of white border on each side.
    expect(side % 4).toBe(0);
    expect((side / 4 - 8 - 17) % 4).toBe(0);
  });

  it("has a white border and the finder pattern in its corners", () => {
    expect(pixel(bitmap, 0, 0)).toBe(255);
    expect(pixel(bitmap, 15, 15)).toBe(255);
    // The top-left finder: dark ring, light ring, dark centre.
    expect(pixel(bitmap, 16, 16)).toBe(0);
    expect(pixel(bitmap, 16 + 4, 16 + 4)).toBe(255);
    expect(pixel(bitmap, 16 + 12, 16 + 12)).toBe(0);
    // ... and the top-right one.
    expect(pixel(bitmap, side - 17, 16)).toBe(0);
    expect(pixel(bitmap, side - 1, side - 1)).toBe(255);
  });

  it("is the same for the same link", () => {
    expect(qrBitmap(link).equals(bitmap)).toBe(true);
  });
});
