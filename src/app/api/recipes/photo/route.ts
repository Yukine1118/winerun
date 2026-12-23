// POST /api/recipes/photo：上傳酒譜照片，回傳公開網址
// 流程：Content-Length 先擋 → 讀檔、檢查 ≤ 2MB → 檔頭判斷格式（不信 file.type）
//       → 資料庫配額檢查並「先佔位」→ sharp 重新轉檔（清 EXIF／GPS）→ 上傳 → 帳本改成實際大小
// 任何一步失敗都會釋放佔位（例外：檔案已上傳但刪不掉 → 保留佔位給排程清）；配額以轉檔後實際存檔大小計。
import { randomUUID } from "node:crypto";
import { getAdminSupabase } from "@/lib/supabase/server";
import { IMAGE_TYPES, sniffImage } from "@/lib/imageSniff";
import { RECIPE_PHOTO_BUCKET } from "@/lib/recipe";
import { ApiError, handle } from "@/lib/server/api";
import { ipHash } from "@/lib/server/clientIp";
import { PHOTO_MAX_BYTES, processPhoto } from "@/lib/server/photoProcess";
import { finalizePhoto, releasePhotoReservation, reservePhoto } from "@/lib/server/rateLimit";

/** multipart 包裝會多一些位元組，整個請求的門檻抓 2MB + 64KB */
const MAX_REQUEST_BYTES = PHOTO_MAX_BYTES + 64 * 1024;
const TOO_LARGE = "照片太大了（上限 2MB）";

export const POST = handle(async (req: Request) => {
  const length = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) throw new ApiError(413, TOO_LARGE);
  const ip = ipHash(req); // 缺 APP_SECRET 就在讀檔前拒絕

  let file: FormDataEntryValue | null = null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    throw new ApiError(400, "上傳格式不正確");
  }
  if (!(file instanceof Blob)) throw new ApiError(400, "沒有收到照片");
  if (file.size > PHOTO_MAX_BYTES) throw new ApiError(413, TOO_LARGE);
  const input = Buffer.from(await file.arrayBuffer());
  if (input.length > PHOTO_MAX_BYTES) throw new ApiError(413, TOO_LARGE);

  const kind = sniffImage(input);
  if (!kind) throw new ApiError(400, "只接受 JPG、PNG、WebP 圖片");

  // 先佔位（以 2MB 計），轉檔成功後再改成實際大小
  const path = `${randomUUID()}.${IMAGE_TYPES[kind].ext}`;
  await reservePhoto(path, ip, PHOTO_MAX_BYTES);

  const storage = getAdminSupabase().storage.from(RECIPE_PHOTO_BUCKET);
  let finished = false;
  let uploaded = false;
  try {
    const photo = await processPhoto(input, kind);
    const { error } = await storage.upload(path, photo.data, {
      contentType: photo.contentType,
      cacheControl: "31536000", // 檔名不會重複，可以讓手機快取一年
      upsert: false,
    });
    if (error) throw error;
    uploaded = true;
    await finalizePhoto(path, photo.data.length);
    finished = true;
  } finally {
    if (!finished) {
      // 只有「檔案沒傳上去」或「檔案已經刪掉」才釋放佔位。
      // 刪檔失敗就保留 pending 列，讓排程（stalePending）之後連檔案一起清掉，不留下帳本找不到的檔案。
      let fileGone = !uploaded;
      if (uploaded) {
        try {
          const { error } = await storage.remove([path]);
          if (error) console.error("上傳後記帳失敗，刪除照片也失敗；保留佔位給排程清理", error);
          else fileGone = true;
        } catch (err) {
          console.error("上傳後記帳失敗，刪除照片也失敗；保留佔位給排程清理", err);
        }
      }
      if (fileGone) await releasePhotoReservation(path);
    }
  }

  return { url: storage.getPublicUrl(path).data.publicUrl };
});
