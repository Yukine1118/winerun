import { describe, expect, it } from "vitest";
import { sniffImage } from "./imageSniff";

const pad = (head: number[], len = 16) => new Uint8Array([...head, ...new Array(Math.max(0, len - head.length)).fill(0)]);

describe("sniffImage", () => {
  it("認得 JPEG、PNG、WebP", () => {
    expect(sniffImage(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffImage(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    const webp = pad([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
    expect(sniffImage(webp)).toBe("webp");
  });

  it("假檔頭、純文字、其他 RIFF（例如 WAV）都擋下", () => {
    expect(sniffImage(new TextEncoder().encode("hello, this is not an image"))).toBeNull();
    expect(sniffImage(pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull(); // GIF
    expect(sniffImage(pad([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45]))).toBeNull(); // WAVE
    expect(sniffImage(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00]))).toBeNull(); // PNG 最後一碼錯
  });

  it("空檔、太短的檔案擋下", () => {
    expect(sniffImage(new Uint8Array())).toBeNull();
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    expect(sniffImage(new Uint8Array(11).fill(0xff))).toBeNull();
  });
});
