import qrcode from "qrcode-generator";

/** Pixels per module, and the white border around the code in modules (the standard's quiet zone). */
const SCALE = 4;
const QUIET = 4;

/**
 * A QR code of `text` as a 24-bit Windows bitmap: black modules on white,
 * error correction M. A BMP because the setup wizard on Windows shows that
 * format without anything else installed.
 */
export function qrBitmap(text: string): Buffer {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const modules = code.getModuleCount();
  const side = (modules + 2 * QUIET) * SCALE;
  // Each row of pixels is padded to a multiple of four bytes.
  const row = Math.ceil((side * 3) / 4) * 4;
  const header = 14 + 40;
  const bitmap = Buffer.alloc(header + row * side, 0xff);

  bitmap.write("BM", 0, "ascii");
  bitmap.writeUInt32LE(bitmap.length, 2);
  bitmap.writeUInt32LE(0, 6);
  bitmap.writeUInt32LE(header, 10);
  bitmap.writeUInt32LE(40, 14);
  bitmap.writeInt32LE(side, 18);
  // Positive height: rows are stored from the bottom up.
  bitmap.writeInt32LE(side, 22);
  bitmap.writeUInt16LE(1, 26);
  bitmap.writeUInt16LE(24, 28);
  bitmap.writeUInt32LE(0, 30);
  bitmap.writeUInt32LE(row * side, 34);
  bitmap.writeInt32LE(2835, 38);
  bitmap.writeInt32LE(2835, 42);
  bitmap.writeUInt32LE(0, 46);
  bitmap.writeUInt32LE(0, 50);

  for (let y = 0; y < side; y++) {
    const moduleRow = Math.floor(y / SCALE) - QUIET;
    const offset = header + (side - 1 - y) * row;
    for (let x = 0; x < side; x++) {
      const moduleColumn = Math.floor(x / SCALE) - QUIET;
      const inside = moduleRow >= 0 && moduleRow < modules && moduleColumn >= 0 && moduleColumn < modules;
      if (inside && code.isDark(moduleRow, moduleColumn)) bitmap.fill(0, offset + x * 3, offset + x * 3 + 3);
    }
  }
  return bitmap;
}
