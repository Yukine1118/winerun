// API 路由測試：用假的 Supabase（記憶體）跑完整的請求流程，不連任何遠端服務。
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSupabase } from "./fakeSupabase.testutil";
import { ADMIN_COOKIE, signAdminSession } from "./adminSession";
import { hashToken } from "./api";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ getAdminSupabase: () => state.db }));
vi.mock("next/server", () => ({ connection: async () => {} }));

import { POST as createRecipe } from "@/app/api/recipes/route";
import { DELETE as deleteRecipe, PATCH as patchRecipe } from "@/app/api/recipes/[id]/route";
import { POST as uploadPhoto } from "@/app/api/recipes/photo/route";
import { POST as adminLogin } from "@/app/api/admin/login/route";
import { GET as adminMe } from "@/app/api/admin/me/route";
import { GET as adminList } from "@/app/api/admin/recipes/route";
import { POST as restoreRecipe } from "@/app/api/admin/recipes/[id]/restore/route";
import { GET as cronCleanup } from "@/app/api/cron/cleanup/route";

// 測試用的假值（不是任何真實密碼）
const APP_SECRET = "test-app-secret-not-real";
const ADMIN_PASSWORD = "test-admin-password-not-real";
const CRON_SECRET = "test-cron-secret-not-real";
const BASE = "https://x.supabase.co";
const PHOTO_PREFIX = `${BASE}/storage/v1/object/public/recipe-photos/`;
const ORIGIN = "https://app.example";

let db: FakeSupabase;

beforeEach(() => {
  db = new FakeSupabase();
  state.db = db;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", BASE);
  vi.stubEnv("APP_SECRET", APP_SECRET);
  vi.stubEnv("RECIPE_ADMIN_PASSWORD", ADMIN_PASSWORD);
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("PHOTO_CLEANUP_ENABLED", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------- 小工具 ----------
type Headers = Record<string, string>;
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) }) as never;
const adminCookie = () => `${ADMIN_COOKIE}=${signAdminSession(Date.now() + 3600_000, APP_SECRET)}`;
const adminHeaders = (): Headers => ({ cookie: adminCookie(), origin: ORIGIN, host: "app.example" });

function jsonReq(url: string, method: string, body: unknown, headers: Headers = {}) {
  return new Request(`${ORIGIN}${url}`, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4", host: "app.example", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function call(res: Promise<Response>) {
  const r = await res;
  return { status: r.status, body: (await r.json()) as Record<string, unknown>, headers: r.headers };
}

const recipeBody = (over: Record<string, unknown> = {}) => ({ name: "琴通寧", base_spirit: "琴酒", ...over });

async function create(over: Record<string, unknown> = {}, headers: Headers = {}) {
  return call(createRecipe(jsonReq("/api/recipes", "POST", recipeBody(over), headers)));
}

const patch = (id: string, body: unknown, headers: Headers = {}) =>
  call(patchRecipe(jsonReq(`/api/recipes/${id}`, "PATCH", body, headers), ctx({ id })));
const del = (id: string, headers: Headers = {}) =>
  call(deleteRecipe(jsonReq(`/api/recipes/${id}`, "DELETE", undefined, headers), ctx({ id })));

/** 舊酒譜：直接塞進資料庫，沒有 recipe_secrets */
function legacyRecipe(over: Record<string, unknown> = {}) {
  const row = {
    id: crypto.randomUUID(),
    name: "舊酒譜",
    base_spirit: "",
    ingredients: [],
    steps: "",
    notes: "",
    photo_url: null,
    created_by: "",
    created_at: new Date().toISOString(),
    deleted_at: null,
    ...over,
  };
  db.tables.recipes.push(row);
  return row;
}

/** 帳本裡一張已上傳、尚未綁定的照片 */
function readyPhoto(path: string, over: Record<string, unknown> = {}) {
  db.files.set(path, { size: 1234 });
  db.tables.photo_uploads.push({
    path,
    bytes: 1234,
    ip_hash: "x",
    recipe_id: null,
    status: "ready",
    created_at: new Date().toISOString(),
    ...over,
  });
  return PHOTO_PREFIX + path;
}

// =====================================================================
describe("POST /api/recipes", () => {
  it("回傳 editToken；資料庫只存雜湊", async () => {
    const res = await create();
    expect(res.status).toBe(200);
    const token = res.body.editToken as string;
    expect(token).toMatch(/^[\w-]{32}$/);
    const recipe = res.body.recipe as { id: string };
    const secret = db.tables.recipe_secrets.find((s) => s.recipe_id === recipe.id)!;
    expect(secret.edit_token_hash).toBe(hashToken(token));
    expect(JSON.stringify(db.tables)).not.toContain(token);
  });

  it("每個 IP 每小時最多 20 份，第 21 份回 429；換 IP 不受影響", async () => {
    for (let i = 0; i < 20; i++) expect((await create()).status).toBe(200);
    const blocked = await create();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("新增太頻繁了，休息一下再試");
    expect(db.tables.recipes).toHaveLength(20);
    expect((await create({}, { "x-forwarded-for": "9.9.9.9" })).status).toBe(200);
  });

  it("缺 APP_SECRET → 503，不會建立酒譜", async () => {
    vi.stubEnv("APP_SECRET", "");
    const res = await create();
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("缺少 APP_SECRET");
    expect(db.tables.recipes).toHaveLength(0);
  });

  it("migration 還沒跑（函式不存在）→ 503 提示 002，不會建立酒譜", async () => {
    db.missing.add("rpc:winerun_rate_take");
    const res = await create();
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("002_recipe_photo_protection.sql");
    expect(db.tables.recipes).toHaveLength(0);
  });

  it("recipe_secrets 表不存在 → 503，剛建的酒譜會被刪掉", async () => {
    db.missing.add("recipe_secrets");
    const res = await create();
    expect(res.status).toBe(503);
    expect(db.tables.recipes).toHaveLength(0);
  });

  it("綁定照片：未綁定的照片 → 綁到新酒譜", async () => {
    const url = readyPhoto("a.jpg");
    const res = await create({ photo_url: url });
    expect(res.status).toBe(200);
    const id = (res.body.recipe as { id: string }).id;
    expect(db.tables.photo_uploads[0].recipe_id).toBe(id);
  });

  it("W-L14：用別份酒譜的照片 → 400，剛建的酒譜會被刪掉", async () => {
    const other = legacyRecipe();
    const url = readyPhoto("b.jpg", { recipe_id: other.id });
    const res = await create({ photo_url: url });
    expect(res.status).toBe(400);
    expect(db.tables.recipes).toHaveLength(1);
  });

  it("還在上傳中（pending）的照片 → 400", async () => {
    const url = readyPhoto("p.jpg", { status: "pending" });
    expect((await create({ photo_url: url })).status).toBe(400);
  });

  it("帳本沒有、Storage 也沒有的照片 → 400", async () => {
    const res = await create({ photo_url: `${PHOTO_PREFIX}ghost.jpg` });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("找不到這張照片");
    expect(db.tables.recipes).toHaveLength(0);
  });

  it("舊程式上傳的照片（帳本沒有、Storage 有）→ 補登 legacy 再綁上", async () => {
    db.files.set("old.jpg", { size: 5555 });
    const res = await create({ photo_url: `${PHOTO_PREFIX}old.jpg` });
    expect(res.status).toBe(200);
    const row = db.tables.photo_uploads.find((p) => p.path === "old.jpg")!;
    expect(row).toMatchObject({ ip_hash: "legacy", bytes: 5555, status: "ready" });
    expect(row.recipe_id).toBe((res.body.recipe as { id: string }).id);
  });

  it("舊程式上傳、但已經有別份酒譜在用的照片 → 400", async () => {
    db.files.set("shared.jpg", { size: 10 });
    legacyRecipe({ photo_url: `${PHOTO_PREFIX}shared.jpg` });
    expect((await create({ photo_url: `${PHOTO_PREFIX}shared.jpg` })).status).toBe(400);
  });
});

// =====================================================================
describe("PATCH / DELETE /api/recipes/<id> 授權", () => {
  async function owned() {
    const res = await create();
    return { id: (res.body.recipe as { id: string }).id, token: res.body.editToken as string };
  }

  it("沒有 token → 403", async () => {
    const { id } = await owned();
    const res = await patch(id, recipeBody({ name: "被改" }));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("not_recipe_owner");
    expect((await del(id)).status).toBe(403);
    expect(db.tables.recipes[0].name).toBe("琴通寧");
  });

  it("錯的 token → 403", async () => {
    const { id } = await owned();
    expect((await patch(id, recipeBody({ name: "被改" }), { "x-recipe-token": "wrong-token" })).status).toBe(403);
    expect((await del(id, { "x-recipe-token": "wrong-token" })).status).toBe(403);
  });

  it("別份酒譜的 token 不能改這份", async () => {
    const a = await owned();
    const b = await owned();
    expect((await patch(a.id, recipeBody(), { "x-recipe-token": b.token })).status).toBe(403);
  });

  it("對的 token → 200，建立者不會被改掉", async () => {
    const res0 = await create({ created_by: "小明" });
    const id = (res0.body.recipe as { id: string }).id;
    const token = res0.body.editToken as string;
    const res = await patch(id, recipeBody({ name: "新名字", created_by: "壞人" }), { "x-recipe-token": token });
    expect(res.status).toBe(200);
    expect(db.tables.recipes[0]).toMatchObject({ name: "新名字", created_by: "小明" });
  });

  it("舊酒譜（沒有 recipe_secrets）沒有管理員 → 403「舊酒譜請找主持人修改」", async () => {
    const old = legacyRecipe();
    const res = await patch(old.id, recipeBody());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("legacy_recipe");
    expect(res.body.error).toBe("舊酒譜請找主持人修改");
    expect((await del(old.id, { "x-recipe-token": "anything" })).status).toBe(403);
  });

  it("管理員 cookie（同源）→ 可以改、刪舊酒譜", async () => {
    const old = legacyRecipe();
    expect((await patch(old.id, recipeBody({ name: "管理員改" }), adminHeaders())).status).toBe(200);
    expect(db.tables.recipes[0].name).toBe("管理員改");
    expect((await del(old.id, adminHeaders())).status).toBe(200);
  });

  it("管理員 cookie 但 Origin 不同（CSRF）→ 403", async () => {
    const old = legacyRecipe();
    const res = await patch(old.id, recipeBody(), { cookie: adminCookie(), origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("bad_origin");
  });

  it("偽造或過期的管理員 cookie → 403", async () => {
    const old = legacyRecipe();
    const forged = `${ADMIN_COOKIE}=${signAdminSession(Date.now() + 3600_000, "wrong-secret")}`;
    expect((await patch(old.id, recipeBody(), { cookie: forged, origin: ORIGIN })).status).toBe(403);
    const expired = `${ADMIN_COOKIE}=${signAdminSession(Date.now() - 1, APP_SECRET)}`;
    expect((await patch(old.id, recipeBody(), { cookie: expired, origin: ORIGIN })).status).toBe(403);
  });

  it("有管理員 cookie 但伺服器缺 APP_SECRET → 503（不放行）", async () => {
    const old = legacyRecipe();
    const headers = adminHeaders();
    vi.stubEnv("APP_SECRET", "");
    const res = await patch(old.id, recipeBody(), headers);
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("缺少 APP_SECRET");
  });

  it("id 格式不對 → 404", async () => {
    expect((await patch("not-a-uuid", recipeBody())).status).toBe(404);
  });

  it("migration 還沒跑（deleted_at 欄位不存在）→ 修改、刪除都 503 提示 002", async () => {
    const old = legacyRecipe();
    db.missing.add("column:deleted_at");
    const p = await patch(old.id, recipeBody(), adminHeaders());
    expect(p.status).toBe(503);
    expect(p.body.error).toContain("002_recipe_photo_protection.sql");
    expect((await del(old.id, adminHeaders())).status).toBe(503);
    expect(db.tables.recipes).toHaveLength(1);
  });

  it("migration 還沒跑（recipe_secrets 不存在）→ 503，不放行", async () => {
    const old = legacyRecipe();
    db.missing.add("recipe_secrets");
    expect((await patch(old.id, recipeBody(), { "x-recipe-token": "x" })).status).toBe(503);
  });
});

// =====================================================================
describe("軟刪除與救回", () => {
  it("DELETE 只設 deleted_at，照片保留；再刪或再改都 404", async () => {
    const url = readyPhoto("keep.jpg");
    const res0 = await create({ photo_url: url });
    const id = (res0.body.recipe as { id: string }).id;
    const token = res0.body.editToken as string;
    expect((await del(id, { "x-recipe-token": token })).status).toBe(200);
    const row = db.tables.recipes.find((r) => r.id === id)!;
    expect(row.deleted_at).toBeTruthy();
    expect(db.files.has("keep.jpg")).toBe(true);
    expect(db.tables.photo_uploads[0].recipe_id).toBe(id);
    expect((await del(id, { "x-recipe-token": token })).status).toBe(404);
    expect((await patch(id, recipeBody(), { "x-recipe-token": token })).status).toBe(404);
  });

  it("管理員可以列出並救回；沒登入不行", async () => {
    const old = legacyRecipe({ deleted_at: new Date().toISOString() });
    const anon = await call(adminList(jsonReq("/api/admin/recipes", "GET", undefined)));
    expect(anon.status).toBe(401);
    const list = await call(adminList(jsonReq("/api/admin/recipes", "GET", undefined, adminHeaders())));
    expect(list.status).toBe(200);
    expect((list.body.recipes as unknown[]).length).toBe(1);

    const restoreReq = (h: Headers) =>
      call(restoreRecipe(jsonReq(`/api/admin/recipes/${old.id}/restore`, "POST", {}, h), ctx({ id: old.id })));
    expect((await restoreReq({})).status).toBe(403); // 沒有 Origin
    expect((await restoreReq({ origin: ORIGIN })).status).toBe(401); // 同源但沒登入
    expect((await restoreReq({ cookie: adminCookie(), origin: "https://evil.example" })).status).toBe(403);
    expect((await restoreReq(adminHeaders())).status).toBe(200);
    expect(db.tables.recipes[0].deleted_at).toBeNull();
    expect((await restoreReq(adminHeaders())).status).toBe(404);
  });
});

// =====================================================================
describe("換照片時的舊照片處理", () => {
  async function ownedWithPhoto(path: string) {
    const res = await create({ photo_url: readyPhoto(path) });
    return { id: (res.body.recipe as { id: string }).id, token: res.body.editToken as string };
  }

  it("換成新照片：舊照片的 Storage 檔和帳本都刪掉，新照片綁上", async () => {
    const { id, token } = await ownedWithPhoto("old1.jpg");
    const newUrl = readyPhoto("new1.jpg");
    expect((await patch(id, recipeBody({ photo_url: newUrl }), { "x-recipe-token": token })).status).toBe(200);
    expect(db.files.has("old1.jpg")).toBe(false);
    expect(db.tables.photo_uploads.map((p) => p.path)).toEqual(["new1.jpg"]);
    expect(db.tables.photo_uploads[0].recipe_id).toBe(id);
  });

  it("舊照片其實也被別份酒譜用（舊資料）→ 不刪，帳本改綁到那份", async () => {
    const { id, token } = await ownedWithPhoto("shared1.jpg");
    const other = legacyRecipe({ photo_url: `${PHOTO_PREFIX}shared1.jpg` });
    expect((await patch(id, recipeBody({ photo_url: null }), { "x-recipe-token": token })).status).toBe(200);
    expect(db.files.has("shared1.jpg")).toBe(true);
    expect(db.tables.photo_uploads[0].recipe_id).toBe(other.id);
  });

  it("帳本說舊照片屬於別份酒譜 → 不刪", async () => {
    const victim = legacyRecipe();
    readyPhoto("victim.jpg", { recipe_id: victim.id });
    // 模擬舊資料：這份酒譜的 photo_url 指向別人的照片
    const mine = legacyRecipe({ photo_url: `${PHOTO_PREFIX}victim.jpg` });
    expect((await patch(mine.id, recipeBody({ photo_url: null }), adminHeaders())).status).toBe(200);
    expect(db.files.has("victim.jpg")).toBe(true);
    expect(db.tables.photo_uploads[0].recipe_id).toBe(victim.id);
  });

  it("舊照片只被已軟刪除的別份酒譜用 → 不刪，帳本改綁到那份", async () => {
    const { id, token } = await ownedWithPhoto("softshared.jpg");
    const other = legacyRecipe({ photo_url: `${PHOTO_PREFIX}softshared.jpg`, deleted_at: new Date().toISOString() });
    expect((await patch(id, recipeBody({ photo_url: null }), { "x-recipe-token": token })).status).toBe(200);
    expect(db.files.has("softshared.jpg")).toBe(true);
    expect(db.tables.photo_uploads[0].recipe_id).toBe(other.id);
  });

  describe("同一份酒譜並發 PATCH（releaseOldPhoto 時自己仍在用舊照片）", () => {
    it("自己這份的 photo_url 仍是舊照片 → 不刪檔，帳本維持綁在自己", async () => {
      const { releaseOldPhoto } = await import("./recipes");
      const { id } = await ownedWithPhoto("race.jpg");
      const url = `${PHOTO_PREFIX}race.jpg`;
      // 模擬：請求 A 把照片換掉，請求 B 又把照片改回 race.jpg；A 接著處理「舊照片」
      expect(db.tables.recipes.find((r) => r.id === id)!.photo_url).toBe(url);
      await releaseOldPhoto(url, id);
      expect(db.files.has("race.jpg")).toBe(true);
      expect(db.tables.photo_uploads).toEqual([expect.objectContaining({ path: "race.jpg", recipe_id: id })]);
    });

    it("自己和別份都在用 → 帳本綁在自己，不會改綁給別人", async () => {
      const { releaseOldPhoto } = await import("./recipes");
      const { id } = await ownedWithPhoto("race2.jpg");
      const url = `${PHOTO_PREFIX}race2.jpg`;
      legacyRecipe({ photo_url: url, created_at: "2000-01-01T00:00:00.000Z" });
      db.tables.recipes.reverse(); // 讓別份排在前面
      await releaseOldPhoto(url, id);
      expect(db.files.has("race2.jpg")).toBe(true);
      expect(db.tables.photo_uploads[0].recipe_id).toBe(id);
    });

    it("帳本未綁定、但自己仍在用 → 綁回自己，不刪檔", async () => {
      const { releaseOldPhoto } = await import("./recipes");
      const url = readyPhoto("race3.jpg");
      const mine = legacyRecipe({ photo_url: url });
      await releaseOldPhoto(url, mine.id);
      expect(db.files.has("race3.jpg")).toBe(true);
      expect(db.tables.photo_uploads[0].recipe_id).toBe(mine.id);
    });

    it("對照組：沒有任何酒譜在用 → 檔案和帳本都刪掉", async () => {
      const { releaseOldPhoto } = await import("./recipes");
      const { id } = await ownedWithPhoto("gone.jpg");
      db.tables.recipes.find((r) => r.id === id)!.photo_url = null;
      await releaseOldPhoto(`${PHOTO_PREFIX}gone.jpg`, id);
      expect(db.files.has("gone.jpg")).toBe(false);
      expect(db.tables.photo_uploads).toHaveLength(0);
    });
  });

  it("PATCH 改用別份酒譜的照片 → 400，內容不變", async () => {
    const { id, token } = await ownedWithPhoto("mine.jpg");
    const other = legacyRecipe();
    const url = readyPhoto("theirs.jpg", { recipe_id: other.id });
    const res = await patch(id, recipeBody({ name: "改", photo_url: url }), { "x-recipe-token": token });
    expect(res.status).toBe(400);
    expect(db.tables.recipes.find((r) => r.id === id)!.name).toBe("琴通寧");
    expect(db.files.has("mine.jpg")).toBe(true);
  });
});

// =====================================================================
describe("POST /api/recipes/photo", () => {
  async function jpeg(width = 64, height = 48) {
    return sharp({ create: { width, height, channels: 3, background: "#c80" } })
      .withExif({ IFD0: { Model: "SecretPhone" } })
      .jpeg()
      .toBuffer();
  }

  function photoReq(data: Buffer | string, { type = "image/jpeg", headers = {} as Headers } = {}) {
    const form = new FormData();
    form.append("file", new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type }), "photo.jpg");
    return new Request(`${ORIGIN}/api/recipes/photo`, {
      method: "POST",
      headers: { "x-forwarded-for": "5.6.7.8", ...headers },
      body: form,
    });
  }

  it("正常 JPEG → 200；存的是轉檔後的檔案，帳本記實際大小、狀態 ready", async () => {
    const res = await call(uploadPhoto(photoReq(await jpeg())));
    expect(res.status).toBe(200);
    const url = res.body.url as string;
    expect(url.startsWith(PHOTO_PREFIX)).toBe(true);
    const path = url.slice(PHOTO_PREFIX.length);
    expect(path).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    const file = db.files.get(path)!;
    expect(file.contentType).toBe("image/jpeg");
    expect(file.data!.includes(Buffer.from("SecretPhone"))).toBe(false);
    expect(db.tables.photo_uploads).toEqual([
      expect.objectContaining({ path, bytes: file.size, status: "ready", recipe_id: null }),
    ]);
  });

  it("PNG、WebP 也可以，副檔名和 contentType 依檔頭決定（不信 file.type）", async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#0f0" } }).png().toBuffer();
    const res = await call(uploadPhoto(photoReq(png, { type: "image/jpeg" })));
    expect(res.status).toBe(200);
    expect(res.body.url as string).toMatch(/\.png$/);
    const webp = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#0f0" } }).webp().toBuffer();
    const res2 = await call(uploadPhoto(photoReq(webp, { type: "text/plain" })));
    expect(res2.body.url as string).toMatch(/\.webp$/);
    expect([...db.files.values()].map((f) => f.contentType).sort()).toEqual(["image/png", "image/webp"]);
  });

  it("改名成 .jpg 的文字檔（宣稱 image/jpeg）→ 400，不佔配額", async () => {
    const res = await call(uploadPhoto(photoReq("hello world, definitely not an image")));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("只接受 JPG、PNG、WebP 圖片");
    expect(db.files.size).toBe(0);
    expect(db.tables.photo_uploads).toHaveLength(0);
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("檔頭是 JPEG 但內容壞掉 → 400，佔位會被釋放", async () => {
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
    const res = await call(uploadPhoto(photoReq(broken)));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("照片無法處理");
    expect(db.tables.photo_uploads).toHaveLength(0);
    expect(db.files.size).toBe(0);
  });

  it("Content-Length 超過 2MB+64KB → 413（讀 body 之前就拒絕）", async () => {
    const req = new Request(`${ORIGIN}/api/recipes/photo`, {
      method: "POST",
      headers: { "content-length": String(2 * 1024 * 1024 + 64 * 1024 + 1), "x-forwarded-for": "5.6.7.8" },
      body: "x",
    });
    const res = await call(uploadPhoto(req));
    expect(res.status).toBe(413);
  });

  it("檔案本身超過 2MB → 413", async () => {
    const big = Buffer.concat([await jpeg(), Buffer.alloc(2 * 1024 * 1024)]);
    const res = await call(uploadPhoto(photoReq(big)));
    expect(res.status).toBe(413);
    expect(db.tables.photo_uploads).toHaveLength(0);
  });

  it("每個 IP 每小時 15 張，第 16 張 429；換 IP 可以", async () => {
    const img = await jpeg();
    for (let i = 0; i < 15; i++) expect((await call(uploadPhoto(photoReq(img)))).status).toBe(200);
    const blocked = await call(uploadPhoto(photoReq(img)));
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("上傳太頻繁了，休息一下再試");
    expect(db.files.size).toBe(15);
    expect((await call(uploadPhoto(photoReq(img, { headers: { "x-forwarded-for": "8.8.8.8" } })))).status).toBe(200);
  });

  it("每個 IP 每天 40 張", async () => {
    const ip = (await import("./clientIp")).ipHash(new Request("http://x", { headers: { "x-forwarded-for": "5.6.7.8" } }));
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    for (let i = 0; i < 40; i++) db.addRateEvent("photo_upload", ip, twoHoursAgo);
    const res = await call(uploadPhoto(photoReq(await jpeg())));
    expect(res.status).toBe(429);
  });

  it("全站今天 150MB 用完 → 429；總量 800MB → 507；都不影響存酒譜", async () => {
    db.tables.photo_uploads.push({
      path: "big-today.jpg", bytes: 149 * 1024 * 1024, ip_hash: "y", recipe_id: null, status: "ready",
      created_at: new Date().toISOString(),
    });
    const day = await call(uploadPhoto(photoReq(await jpeg())));
    expect(day.status).toBe(429);
    expect(day.body.error).toBe("今天的照片空間用完了，明天再試");

    db.tables.photo_uploads = [{
      path: "big-old.jpg", bytes: 799 * 1024 * 1024, ip_hash: "y", recipe_id: null, status: "ready",
      created_at: new Date(Date.now() - 10 * 86400_000).toISOString(),
    }];
    const total = await call(uploadPhoto(photoReq(await jpeg())));
    expect(total.status).toBe(507);
    expect(total.body.error).toBe("照片空間快滿了，請通知主持人");

    expect((await create()).status).toBe(200);
  });

  it("缺 APP_SECRET → 503，不會上傳", async () => {
    vi.stubEnv("APP_SECRET", "");
    const res = await call(uploadPhoto(photoReq(await jpeg())));
    expect(res.status).toBe(503);
    expect(db.files.size).toBe(0);
  });

  describe("上傳成功但記帳（finalizePhoto）失敗", () => {
    const failFinalize = () => {
      db.failWhen = (q) => q.table === "photo_uploads" && q.action === "update";
    };

    it("刪檔成功 → 檔案和 pending 佔位都清掉", async () => {
      failFinalize();
      const res = await call(uploadPhoto(photoReq(await jpeg())));
      expect(res.status).toBe(500);
      expect(db.files.size).toBe(0);
      expect(db.tables.photo_uploads).toHaveLength(0);
    });

    it("刪檔也失敗 → 保留 pending 佔位（不留下帳本找不到的檔案），之後排程連檔案一起清掉", async () => {
      failFinalize();
      db.failStorageRemove = true;
      const res = await call(uploadPhoto(photoReq(await jpeg())));
      expect(res.status).toBe(500);
      expect(db.files.size).toBe(1);
      const [path] = [...db.files.keys()];
      expect(db.tables.photo_uploads).toEqual([expect.objectContaining({ path, status: "pending" })]);

      // 一小時後排程把殘留佔位和檔案一起清掉
      db.failWhen = null;
      db.failStorageRemove = false;
      db.tables.photo_uploads[0].created_at = new Date(Date.now() - 2 * 3600_000).toISOString();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      const cron = await call(
        cronCleanup(new Request(`${ORIGIN}/api/cron/cleanup`, { headers: { authorization: `Bearer ${CRON_SECRET}` } })),
      );
      expect(cron.body.stalePending).toMatchObject({ found: 1, deleted: 1 });
      expect(db.files.size).toBe(0);
      expect(db.tables.photo_uploads).toHaveLength(0);
    });

    it("Storage 上傳本身失敗 → 釋放佔位", async () => {
      const realFrom = db.storage.from;
      db.storage.from = (bucket: string) => ({
        ...realFrom(bucket),
        upload: async () => ({ data: null, error: { message: "upload failed" } }),
      });
      const res = await call(uploadPhoto(photoReq(await jpeg())));
      expect(res.status).toBe(500);
      expect(db.tables.photo_uploads).toHaveLength(0);
    });
  });

  it("migration 還沒跑（配額函式不存在）→ 503，不會上傳", async () => {
    db.missing.add("rpc:winerun_photo_reserve");
    const res = await call(uploadPhoto(photoReq(await jpeg())));
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("002_recipe_photo_protection.sql");
    expect(db.files.size).toBe(0);
  });
});

// =====================================================================
describe("管理員登入", () => {
  const login = (password: string, headers: Headers = {}) =>
    call(adminLogin(jsonReq("/api/admin/login", "POST", { password }, { origin: ORIGIN, ...headers })));

  it("密碼正確 → Set-Cookie（HttpOnly; Secure; SameSite=Strict），/me 回 admin: true", async () => {
    const res = await login(ADMIN_PASSWORD);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain(`${ADMIN_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).not.toContain(ADMIN_PASSWORD);
    const value = cookie.split(";")[0];
    const me = await call(adminMe(jsonReq("/api/admin/me", "GET", undefined, { cookie: value })));
    expect(me.body.admin).toBe(true);
    const anon = await call(adminMe(jsonReq("/api/admin/me", "GET", undefined)));
    expect(anon.body.admin).toBe(false);
  });

  it("連錯 5 次都是 401，第 6 次 429（就算密碼對也一樣）", async () => {
    for (let i = 0; i < 5; i++) expect((await login("wrong")).status).toBe(401);
    expect((await login("wrong")).status).toBe(429);
    expect((await login(ADMIN_PASSWORD)).status).toBe(429);
  });

  it("登入成功不算失敗次數", async () => {
    for (let i = 0; i < 6; i++) expect((await login(ADMIN_PASSWORD)).status).toBe(200);
  });

  it("不同來源 → 403", async () => {
    expect((await login(ADMIN_PASSWORD, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("缺 RECIPE_ADMIN_PASSWORD 或 APP_SECRET → 503", async () => {
    vi.stubEnv("RECIPE_ADMIN_PASSWORD", "");
    const a = await login("anything");
    expect(a.status).toBe(503);
    expect(a.body.error).toContain("缺少 RECIPE_ADMIN_PASSWORD");
    vi.stubEnv("RECIPE_ADMIN_PASSWORD", ADMIN_PASSWORD);
    vi.stubEnv("APP_SECRET", "");
    expect((await login(ADMIN_PASSWORD)).status).toBe(503);
  });

  it("migration 還沒跑 → 503", async () => {
    db.missing.add("rpc:winerun_rate_take");
    expect((await login(ADMIN_PASSWORD)).status).toBe(503);
  });

  it("/me：缺 APP_SECRET 時一律不是管理員", async () => {
    vi.stubEnv("APP_SECRET", "");
    const me = await call(adminMe(jsonReq("/api/admin/me", "GET", undefined, { cookie: adminCookie() })));
    expect(me.body.admin).toBe(false);
  });
});

// =====================================================================
describe("GET /api/cron/cleanup", () => {
  const cron = (query = "", headers: Headers = { authorization: `Bearer ${CRON_SECRET}` }) =>
    call(cronCleanup(new Request(`${ORIGIN}/api/cron/cleanup${query}`, { headers })));
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const DAY = 86400_000;

  function seed() {
    const live = legacyRecipe({ photo_url: `${PHOTO_PREFIX}bound.jpg` });
    readyPhoto("bound.jpg", { recipe_id: live.id, created_at: ago(10 * DAY) });
    readyPhoto("orphan-old.jpg", { created_at: ago(2 * DAY) });
    readyPhoto("orphan-new.jpg", { created_at: ago(3600_000) });
    // 帳本說是孤兒，但其實有酒譜在用（例如回復成舊程式期間存的）
    const user = legacyRecipe({ photo_url: `${PHOTO_PREFIX}orphan-used.jpg` });
    readyPhoto("orphan-used.jpg", { created_at: ago(2 * DAY) });
    readyPhoto("pending-old.jpg", { status: "pending", created_at: ago(2 * 3600_000) });
    readyPhoto("pending-new.jpg", { status: "pending", created_at: ago(60_000) });
    const expired = legacyRecipe({ deleted_at: ago(31 * DAY) });
    const recent = legacyRecipe({ deleted_at: ago(29 * DAY) });
    db.addRateEvent("recipe_create", "k", ago(8 * DAY));
    db.addRateEvent("recipe_create", "k", ago(DAY));
    return { live, user, expired, recent };
  }

  it("沒帶或帶錯 CRON_SECRET → 401", async () => {
    expect((await cron("", {})).status).toBe(401);
    expect((await cron("", { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await cron("", { authorization: CRON_SECRET })).status).toBe(401);
  });

  it("沒設定 CRON_SECRET → 503（不會用空字串放行）", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await cron("", { authorization: "Bearer " });
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("缺少 CRON_SECRET");
  });

  it("預設 dry-run：只列數量，什麼都不刪", async () => {
    seed();
    const before = JSON.stringify(db.tables);
    const filesBefore = db.files.size;
    const res = await cron();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      dryRun: true,
      orphanPhotos: { found: 2, stillUsed: 1, deleted: 0 },
      stalePending: { found: 1, deleted: 0 },
      expiredRecipes: { found: 1, deleted: 0 },
      oldRateEvents: { found: 1, deleted: 0 },
    });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(db.files.size).toBe(filesBefore);
  });

  it("PHOTO_CLEANUP_ENABLED=true 但 ?dryRun=1 → 還是 dry-run", async () => {
    seed();
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
    const res = await cron("?dryRun=1");
    expect(res.body.dryRun).toBe(true);
    expect(db.files.has("orphan-old.jpg")).toBe(true);
  });

  it("PHOTO_CLEANUP_ENABLED=true → 真的刪：只刪該刪的", async () => {
    const { user, expired, recent } = seed();
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
    const res = await cron();
    expect(res.body).toMatchObject({
      dryRun: false,
      orphanPhotos: { found: 2, stillUsed: 1, deleted: 1 },
      stalePending: { found: 1, deleted: 1 },
      expiredRecipes: { found: 1, deleted: 1 },
      oldRateEvents: { found: 1, deleted: 1 },
      errors: [],
    });
    // 照片：超過 24 小時的孤兒、殘留佔位被刪；其他保留
    expect(db.files.has("orphan-old.jpg")).toBe(false);
    expect(db.files.has("pending-old.jpg")).toBe(false);
    for (const keep of ["bound.jpg", "orphan-new.jpg", "orphan-used.jpg", "pending-new.jpg"]) {
      expect(db.files.has(keep)).toBe(true);
    }
    const paths = db.tables.photo_uploads.map((p) => p.path).sort();
    expect(paths).toEqual(["bound.jpg", "orphan-new.jpg", "orphan-used.jpg", "pending-new.jpg"]);
    // 有酒譜在用的「孤兒」被補綁
    expect(db.tables.photo_uploads.find((p) => p.path === "orphan-used.jpg")!.recipe_id).toBe(user.id);
    // 酒譜：超過 30 天的硬刪，29 天的保留
    const ids = db.tables.recipes.map((r) => r.id);
    expect(ids).not.toContain(expired.id);
    expect(ids).toContain(recent.id);
    // 速率事件：7 天前的刪掉
    expect(db.tables.rate_events).toHaveLength(1);
  });

  it("Storage 刪檔失敗 → 帳本補回，回報錯誤", async () => {
    readyPhoto("orphan-old.jpg", { created_at: ago(2 * DAY) });
    db.failStorageRemove = true;
    vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
    const res = await cron();
    expect((res.body.errors as string[]).length).toBeGreaterThan(0);
    expect(db.tables.photo_uploads.map((p) => p.path)).toEqual(["orphan-old.jpg"]);
  });

  it("migration 還沒跑 → 503", async () => {
    db.missing.add("photo_uploads");
    expect((await cron()).status).toBe(503);
  });

  describe("超過 40 筆時 .in(...) 分塊", () => {
    const sizes = (table: string, column: string) =>
      db.inCalls.filter((c) => c.table === table && c.column === column).map((c) => c.values.length);
    const name = (prefix: string, i: number) => `${prefix}-${String(i).padStart(3, "0")}.jpg`;

    /** 100 張孤兒（其中 2 張其實有酒譜在用，分在不同塊）、90 張殘留佔位、95 份過期酒譜 */
    function seedMany() {
      const users = [5, 85].map((i) => legacyRecipe({ photo_url: PHOTO_PREFIX + name("orphan", i) }));
      for (let i = 0; i < 100; i++) readyPhoto(name("orphan", i), { created_at: ago(2 * DAY) });
      for (let i = 0; i < 90; i++) readyPhoto(name("pending", i), { status: "pending", created_at: ago(2 * 3600_000) });
      const keep = legacyRecipe({ deleted_at: ago(29 * DAY) });
      for (let i = 0; i < 95; i++) legacyRecipe({ deleted_at: ago(31 * DAY) });
      return { users, keep };
    }

    it("chunks() 每塊最多 40 筆、順序不變", async () => {
      const { chunks, IN_CHUNK } = await import("./cleanup");
      expect(IN_CHUNK).toBe(40);
      const items = Array.from({ length: 81 }, (_, i) => i);
      const parts = chunks(items);
      expect(parts.map((p) => p.length)).toEqual([40, 40, 1]);
      expect(parts.flat()).toEqual(items);
      expect(chunks([])).toEqual([]);
    });

    it("真的刪：每個 .in 都 ≤ 40 筆、分成多次查詢，結果和一次查完全一樣", async () => {
      const { users, keep } = seedMany();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      const res = await cron();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        dryRun: false,
        orphanPhotos: { found: 100, stillUsed: 2, deleted: 98 },
        stalePending: { found: 90, deleted: 90 },
        expiredRecipes: { found: 95, deleted: 95 },
        errors: [],
      });
      expect(Math.max(...db.inCalls.map((c) => c.values.length))).toBeLessThanOrEqual(40);
      expect(sizes("recipes", "photo_url")).toEqual([40, 40, 20]);
      expect(sizes("photo_uploads", "path")).toEqual([40, 40, 18, 40, 40, 10]); // 98 張孤兒 + 90 個佔位
      expect(sizes("recipes", "id")).toEqual([40, 40, 15]);

      // 有酒譜在用的兩張（在第 1、3 塊）保留並補綁；其他全部刪掉
      expect(db.tables.photo_uploads.map((p) => [p.path, p.recipe_id])).toEqual([
        [name("orphan", 5), users[0].id],
        [name("orphan", 85), users[1].id],
      ]);
      expect([...db.files.keys()].sort()).toEqual([name("orphan", 5), name("orphan", 85)]);
      expect(db.tables.recipes.map((r) => r.id).sort()).toEqual([...users.map((u) => u.id), keep.id].sort());
    });

    it("dry-run 也分塊查「還有沒有人在用」，數量正確，什麼都不刪", async () => {
      seedMany();
      const filesBefore = db.files.size;
      const res = await cron();
      expect(res.body).toMatchObject({ dryRun: true, orphanPhotos: { found: 100, stillUsed: 2, deleted: 0 } });
      expect(sizes("recipes", "photo_url")).toEqual([40, 40, 20]);
      expect(sizes("photo_uploads", "path")).toEqual([]);
      expect(db.files.size).toBe(filesBefore);
    });

    it("「誰還在用」的第 2 塊查詢失敗 → 整個中止（500），一張都不刪", async () => {
      seedMany();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      let n = 0;
      db.failWhen = (q) => q.table === "recipes" && q.action === "select" && !!q.inValues.photo_url && ++n === 2;
      const filesBefore = db.files.size;
      const rowsBefore = db.tables.photo_uploads.length;
      const res = await cron();
      expect(res.status).toBe(500);
      expect(db.files.size).toBe(filesBefore);
      expect(db.tables.photo_uploads).toHaveLength(rowsBefore);
      expect(db.tables.recipes).toHaveLength(98);
    });

    it("刪孤兒照片的第 2 塊失敗 → 回報錯誤；第 1 塊已完整刪掉，失敗那塊和之後的檔案、帳本都還在", async () => {
      seedMany();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      let n = 0;
      db.failWhen = (q) =>
        q.table === "photo_uploads" && q.action === "delete" && !!q.inValues.path && q.inValues.path.some((p) => String(p).startsWith("orphan-")) && ++n === 2;
      const res = await cron();
      expect(res.status).toBe(200);
      expect(res.body.orphanPhotos).toMatchObject({ found: 100, stillUsed: 2, deleted: 40 });
      expect((res.body.errors as string[]).some((e) => e.startsWith("刪孤兒照片失敗"))).toBe(true);
      const orphanRows = db.tables.photo_uploads.filter((p) => String(p.path).startsWith("orphan-"));
      expect(orphanRows).toHaveLength(60); // 100 − 40
      // 帳本和檔案一致：留下來的帳本列，檔案都還在；被刪的帳本列，檔案也刪了
      for (const r of orphanRows) expect(db.files.has(String(r.path))).toBe(true);
      expect([...db.files.keys()].filter((k) => k.startsWith("orphan-"))).toHaveLength(60);
      // 其他步驟照常進行
      expect(res.body.stalePending).toMatchObject({ found: 90, deleted: 90 });
      expect(res.body.expiredRecipes).toMatchObject({ found: 95, deleted: 95 });
    });

    it("刪孤兒照片時第 2 塊的 Storage 刪檔失敗 → 那塊帳本補回、回報錯誤", async () => {
      seedMany();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      const fake = db.storage.from("recipe-photos");
      let n = 0;
      const realFrom = db.storage.from;
      db.storage.from = (bucket: string) => ({
        ...realFrom(bucket),
        remove: async (paths: string[]) =>
          ++n === 2 ? { data: null, error: { message: "storage down" } } : fake.remove(paths),
      });
      const res = await cron();
      expect(res.body.orphanPhotos).toMatchObject({ deleted: 40 });
      expect((res.body.errors as string[]).some((e) => e.includes("storage down"))).toBe(true);
      const orphanRows = db.tables.photo_uploads.filter((p) => String(p.path).startsWith("orphan-"));
      expect(orphanRows).toHaveLength(60);
      for (const r of orphanRows) expect(db.files.has(String(r.path))).toBe(true);
    });

    it("硬刪酒譜的第 2 塊失敗 → 回報錯誤，只刪了第 1 塊，沒刪到 29 天的", async () => {
      const { keep } = seedMany();
      vi.stubEnv("PHOTO_CLEANUP_ENABLED", "true");
      let n = 0;
      db.failWhen = (q) => q.table === "recipes" && q.action === "delete" && ++n === 2;
      const res = await cron();
      expect(res.body.expiredRecipes).toMatchObject({ found: 95, deleted: 40 });
      expect((res.body.errors as string[]).some((e) => e.startsWith("硬刪酒譜失敗"))).toBe(true);
      expect(db.tables.recipes).toHaveLength(98 - 40);
      expect(db.tables.recipes.map((r) => r.id)).toContain(keep.id);
    });
  });
});
