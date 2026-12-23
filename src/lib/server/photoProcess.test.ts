import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { sniffImage } from "@/lib/imageSniff";
import { ApiError } from "./api";
import { PHOTO_MAX_BYTES, PHOTO_MAX_EDGE, processPhoto } from "./photoProcess";

/** 產生一張帶 EXIF（含 GPS）與 orientation 的測試圖 */
async function makeImage(
  format: "jpeg" | "png" | "webp",
  { width = 400, height = 200, orientation }: { width?: number; height?: number; orientation?: number } = {},
) {
  // 左半紅、右半藍，用來確認轉正後的方向
  const left = await sharp({ create: { width: width / 2, height, channels: 3, background: "#ff0000" } }).png().toBuffer();
  let img = sharp({ create: { width, height, channels: 3, background: "#0000ff" } }).composite([
    { input: left, left: 0, top: 0 },
  ]);
  const exif = {
    IFD0: { Make: "TestCam", Model: "SecretPhone" },
    IFD3: { GPSLatitudeRef: "N", GPSLatitude: "25/1 2/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "121/1 33/1 0/1" },
  };
  img = img.withExif(exif);
  if (orientation) img = img.withMetadata({ orientation });
  if (format === "jpeg") img = img.jpeg();
  else if (format === "png") img = img.png();
  else img = img.webp();
  return img.toBuffer();
}

const hasAscii = (buf: Buffer, text: string) => buf.includes(Buffer.from(text, "latin1"));

describe("processPhoto（sharp 重新轉檔）", () => {
  it("測試圖本身確實帶有 EXIF 與 GPS（確認測試有意義）", async () => {
    const input = await makeImage("jpeg", { orientation: 6 });
    const meta = await sharp(input).metadata();
    expect(meta.exif).toBeDefined();
    expect(meta.orientation).toBe(6);
    expect(hasAscii(input, "Exif")).toBe(true);
    expect(hasAscii(input, "SecretPhone")).toBe(true);
  });

  for (const format of ["jpeg", "png", "webp"] as const) {
    it(`${format}：輸出沒有 EXIF／GPS／orientation，格式維持不變`, async () => {
      const input = await makeImage(format, { orientation: 6 });
      const out = await processPhoto(input, format);
      const meta = await sharp(out.data).metadata();
      expect(meta.format).toBe(format);
      expect(out.kind).toBe(format);
      expect(sniffImage(out.data)).toBe(format);
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(hasAscii(out.data, "Exif")).toBe(false);
      expect(hasAscii(out.data, "GPS")).toBe(false);
      expect(hasAscii(out.data, "SecretPhone")).toBe(false);
      expect(out.data.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    });
  }

  it("contentType 與副檔名依輸出格式決定", async () => {
    const out = await processPhoto(await makeImage("png"), "png");
    expect(out.contentType).toBe("image/png");
    expect(out.ext).toBe("png");
  });

  it("orientation=6 的橫圖：輸出寬高互換，並依方向轉正（左邊紅 → 轉到上面）", async () => {
    const input = await makeImage("jpeg", { width: 400, height: 200, orientation: 6 });
    const out = await processPhoto(input, "jpeg");
    expect(out.width).toBe(200);
    expect(out.height).toBe(400);
    const { data, info } = await sharp(out.data).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    // orientation 6 = 順時針轉 90°：原本左半（紅）會在上面，右半（藍）在下面
    const top = pixel(100, 50);
    const bottom = pixel(100, 350);
    expect(top[0]).toBeGreaterThan(200);
    expect(top[2]).toBeLessThan(60);
    expect(bottom[2]).toBeGreaterThan(200);
    expect(bottom[0]).toBeLessThan(60);
  });

  it("長邊縮到最多 1600px、不放大小圖", async () => {
    const big = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const out = await processPhoto(big, "jpeg");
    expect(out.width).toBe(PHOTO_MAX_EDGE);
    expect(out.height).toBe(Math.round((1000 * PHOTO_MAX_EDGE) / 3000));

    const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const out2 = await processPhoto(small, "jpeg");
    expect([out2.width, out2.height]).toEqual([300, 200]);
  });

  it("超過像素上限（解壓炸彈）被拒絕：400", async () => {
    // 8000 x 6000 = 4,800 萬像素，壓縮後檔案很小
    const bomb = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: "#000" } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(PHOTO_MAX_BYTES);
    const err = await processPhoto(bomb, "png").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("照片無法處理");
  });

  it("假檔頭（JPEG 開頭後面是垃圾）被拒絕：400", async () => {
    const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("this is not really a jpeg file at all")]);
    const err = await processPhoto(fake, "jpeg").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
  });

  it("檔頭和實際格式不一致（PNG 檔宣稱是 JPEG）被拒絕：400", async () => {
    const png = await makeImage("png");
    const err = await processPhoto(png, "jpeg").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
  });

  it("雜訊很多的大圖也會壓到 2MB 以下", async () => {
    const w = 1600;
    const h = 1600;
    const noise = Buffer.alloc(w * h * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const input = await sharp(noise, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 100 }).toBuffer();
    const out = await processPhoto(input, "webp");
    expect(out.data.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
  });
});
