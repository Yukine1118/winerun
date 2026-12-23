// UUID 格式檢查：網址或 body 帶進來的 id 先檢查格式，
// 避免把亂打的字串丟給資料庫（會變成 500 並把資料庫錯誤訊息回給使用者）
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** 可省略的 id 欄位：格式正確就回傳，其他（空值、亂碼）一律當作沒有 */
export function optionalUuid(value: unknown): string | null {
  return isUuid(value) ? value : null;
}
