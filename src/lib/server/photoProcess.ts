// 照片重新轉檔（只在伺服器端執行）：
// 依 EXIF 方向轉正 → 長邊縮到最多 1600px（不放大）→ 用原本的格式重新輸出。
// 重新輸出時 sharp 預設就會丟掉所有 metadata（EXIF、GPS、XMP、ICC），
// 所以這裡「不要」呼叫 withMetadata / keepExif / keepMetadata。
import sharp from "sharp";
import type { Metadata, OutputInfo } from "sharp";
import { IMAGE_TYPES, type ImageKind } from "@/lib/imageSniff";
import { ApiError } from "./api";

/** 單檔上限（原檔與轉檔後都適用） */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
/** 解壓炸彈防護：解碼前就拒絕超過這個像素數的圖 */
export const PHOTO_MAX_INPUT_PIXELS = 40_000_000;
/** 輸出長邊上限 */
export const PHOTO_MAX_EDGE = 1600;

// 轉檔後還是太大時，依序嘗試更小的尺寸／更低的品質
const ATTEMPTS: { edge: number; quality: number }[] = [
  { edge: PHOTO_MAX_EDGE, quality: 82 },
  { edge: PHOTO_MAX_EDGE, quality: 70 },
  { edge: 1280, quality: 65 },
  { edge: 1024, quality: 60 },
  { edge: 800, quality: 55 },
];

export interface ProcessedPhoto {
  data: Buffer;
  kind: ImageKind;
  contentType: string;
  ext: string;
  width: number;
  height: number;
}

const unreadable = () => new ApiError(400, "照片無法處理：請換一張 JPG、PNG 或 WebP 照片", "photo_unreadable");

function encode(kind: ImageKind, input: Buffer, edge: number, quality: number): Promise<{ data: Buffer; info: OutputInfo }> {
  let pipeline = sharp(input, { limitInputPixels: PHOTO_MAX_INPUT_PIXELS })
    .rotate() // 無參數 = 依 EXIF orientation 轉正
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true });
  if (kind === "jpeg") pipeline = pipeline.jpeg({ quality, mozjpeg: true });
  else if (kind === "webp") pipeline = pipeline.webp({ quality });
  // PNG 是無損格式：品質參數換成調色盤量化，畫質損失不大但檔案小很多
  // （sharp 的 png quality 會自動開 palette，所以只有要量化時才帶）
  else pipeline = pipeline.png(quality < 82 ? { compressionLevel: 9, palette: true, quality } : { compressionLevel: 9 });
  return pipeline.toBuffer({ resolveWithObject: true });
}

/**
 * 重新轉檔。kind 是用檔頭判斷出來的格式；sharp 解出來的格式不一致也拒絕。
 * 失敗（解不開、像素太多、壓不到 2MB 以下）一律丟 400。
 */
export async function processPhoto(input: Buffer, kind: ImageKind): Promise<ProcessedPhoto> {
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: PHOTO_MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw unreadable();
  }
  if (meta.format !== kind || !meta.width || !meta.height) throw unreadable();
  if (meta.width * meta.height > PHOTO_MAX_INPUT_PIXELS) {
    throw new ApiError(400, "照片無法處理：像素太多了，請換一張小一點的照片", "photo_too_many_pixels");
  }

  for (const { edge, quality } of ATTEMPTS) {
    let out: { data: Buffer; info: OutputInfo };
    try {
      out = await encode(kind, input, edge, quality);
    } catch {
      throw unreadable();
    }
    if (out.data.length <= PHOTO_MAX_BYTES) {
      return {
        data: out.data,
        kind,
        contentType: IMAGE_TYPES[kind].mime,
        ext: IMAGE_TYPES[kind].ext,
        width: out.info.width,
        height: out.info.height,
      };
    }
  }
  throw new ApiError(400, "照片壓縮後還是超過 2MB，請換一張照片", "photo_too_large");
}
