-- =====================================================================
-- 002：酒譜編輯權限、軟刪除、照片帳本與配額、速率限制、bucket 限制
--
-- 用途（W-H1／W-H2）：
--   1) recipe_secrets：每份酒譜的編輯鑰匙（只存 SHA-256 雜湊，瀏覽器讀不到）
--   2) recipes.deleted_at：軟刪除；瀏覽器（public read）只看得到沒被刪除的酒譜
--   3) photo_uploads：照片帳本（配額、孤兒照片清理、一張照片只能給一份酒譜用）
--   4) rate_events：速率限制事件（新增酒譜、管理員登入、照片上傳次數）
--   5) 資料庫函式：在單一交易內用 advisory lock 序列化「檢查配額＋記帳」，避免同時送出時超額
--   6) recipe-photos bucket：單檔 2MB、只收 JPEG／PNG／WebP
--   7) 把 bucket 裡既有的照片補進帳本（只讀 storage.objects，不刪任何東西）
--
-- 執行方式：Supabase 後台 → SQL Editor → 貼上全部 → Run。可以重複執行。
-- 執行順序：⚠️ 先執行這個檔案，再部署新程式。
--   新程式找不到這裡建立的表、欄位或函式時，會拒絕新增／修改／刪除／上傳（不會放行）。
-- 往後相容：舊版程式在這個結構上仍能新增、修改、硬刪除酒譜與上傳照片
--   （舊程式不寫帳本；之後新程式綁定照片時會把這種照片補登為 legacy）。
-- 可攜性：只用標準 PostgreSQL 語法；anon／authenticated／service_role 這些 Supabase 角色
--   不存在時（例如本機 PGlite 測試）會自動略過權限設定。
-- =====================================================================

begin;

-- ---------- 1) 酒譜編輯 token（只存雜湊；沒有任何 policy → 瀏覽器讀不到）----------
create table if not exists recipe_secrets (
  recipe_id        uuid primary key references recipes (id) on delete cascade,
  edit_token_hash  text not null,
  created_at       timestamptz not null default now()
);
alter table recipe_secrets enable row level security;

-- ---------- 2) 軟刪除：被刪的酒譜瀏覽器看不到 ----------
alter table recipes add column if not exists deleted_at timestamptz;
create index if not exists recipes_deleted_idx on recipes (deleted_at) where deleted_at is not null;

-- 注意：001 的 do block 只在「public read」不存在時才建立，所以之後重跑 001 不會把這條蓋回 using (true)
drop policy if exists "public read" on recipes;
create policy "public read" on recipes for select using (deleted_at is null);

-- ---------- 3) 照片帳本 ----------
-- status：pending = 已佔用配額、還在上傳；ready = 已存進 Storage
-- bytes：pending 時是預先佔用的大小（2MB），上傳成功後改成實際存檔大小
create table if not exists photo_uploads (
  path        text primary key,                         -- bucket 內檔名，例如 <uuid>.jpg
  bytes       bigint not null check (bytes > 0),
  ip_hash     text not null,                            -- HMAC-SHA256(IP, APP_SECRET)；舊資料為 'legacy'
  recipe_id   uuid references recipes (id) on delete set null,
  status      text not null default 'ready',
  created_at  timestamptz not null default now()
);
-- 表若是之前用草稿版建立的，補上 status 欄位與檢查
alter table photo_uploads add column if not exists status text not null default 'ready';
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'photo_uploads_status_check' and conrelid = 'public.photo_uploads'::regclass
  ) then
    alter table photo_uploads
      add constraint photo_uploads_status_check check (status in ('pending', 'ready'));
  end if;
end $$;
create index if not exists photo_uploads_ip_idx       on photo_uploads (ip_hash, created_at desc);
create index if not exists photo_uploads_created_idx  on photo_uploads (created_at);
create index if not exists photo_uploads_orphan_idx   on photo_uploads (created_at) where recipe_id is null;
create index if not exists photo_uploads_recipe_idx   on photo_uploads (recipe_id);
alter table photo_uploads enable row level security;

-- ---------- 4) 速率限制事件 ----------
create table if not exists rate_events (
  id          bigint generated always as identity primary key,
  kind        text not null,                            -- 'recipe_create' / 'admin_login' / 'photo_upload'
  key_hash    text not null,
  created_at  timestamptz not null default now()
);
create index if not exists rate_events_lookup_idx  on rate_events (kind, key_hash, created_at desc);
create index if not exists rate_events_created_idx on rate_events (created_at);
alter table rate_events enable row level security;

-- 注意：這三張新表「不要」加進 supabase_realtime publication，也不要加任何 policy

-- ---------- 5) 資料庫函式（只給伺服器的 service_role 呼叫）----------

-- 速率限制：在時間窗內次數未滿就記一筆並回傳事件 id；已滿回傳 null。
-- 同一個 kind + key 用 advisory lock 排隊，同時送出也不會超過上限。
create or replace function public.winerun_rate_take(
  p_kind text, p_key_hash text, p_window_seconds int, p_limit int
) returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  n bigint;
  new_id bigint;
begin
  if p_kind is null or p_key_hash is null or p_window_seconds < 1 or p_limit < 1 then
    raise exception 'winerun_rate_take: invalid arguments';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('winerun_rate:' || p_kind || ':' || p_key_hash, 0));
  select count(*) into n
  from public.rate_events
  where kind = p_kind and key_hash = p_key_hash
    and created_at > now() - make_interval(secs => p_window_seconds);
  if n >= p_limit then
    return null;
  end if;
  insert into public.rate_events (kind, key_hash) values (p_kind, p_key_hash)
  returning id into new_id;
  return new_id;
end $$;

-- 照片配額：檢查通過就「先佔位」（status = pending、bytes = p_reserve_bytes），回傳 'ok'；
-- 不通過回傳原因：'ip_hour' / 'ip_day' / 'site_day' / 'site_total'。
-- 全站共用一把 advisory lock，所有上傳的「檢查＋佔位」依序進行。
create or replace function public.winerun_photo_reserve(
  p_path text,
  p_ip_hash text,
  p_reserve_bytes bigint,
  p_ip_hour_limit int,
  p_ip_day_limit int,
  p_site_day_bytes bigint,
  p_site_total_bytes bigint
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  n bigint;
  used bigint;
begin
  if p_path is null or p_ip_hash is null or p_reserve_bytes < 1 then
    raise exception 'winerun_photo_reserve: invalid arguments';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('winerun_photo_quota', 0));

  -- 每個 IP 的上傳次數記在 rate_events（換照片刪掉舊帳本也不會把次數歸零）
  select count(*) into n from public.rate_events
  where kind = 'photo_upload' and key_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if n >= p_ip_hour_limit then return 'ip_hour'; end if;

  select count(*) into n from public.rate_events
  where kind = 'photo_upload' and key_hash = p_ip_hash and created_at > now() - interval '1 day';
  if n >= p_ip_day_limit then return 'ip_day'; end if;

  select coalesce(sum(bytes), 0) into used from public.photo_uploads
  where created_at > now() - interval '1 day';
  if used + p_reserve_bytes > p_site_day_bytes then return 'site_day'; end if;

  select coalesce(sum(bytes), 0) into used from public.photo_uploads;
  if used + p_reserve_bytes > p_site_total_bytes then return 'site_total'; end if;

  insert into public.rate_events (kind, key_hash) values ('photo_upload', p_ip_hash);
  insert into public.photo_uploads (path, bytes, ip_hash, status)
  values (p_path, p_reserve_bytes, p_ip_hash, 'pending');
  return 'ok';
end $$;

-- 照片綁定到酒譜：回傳
--   'ok'      剛綁上（或補登 legacy 後綁上）
--   'same'    本來就綁在這份酒譜
--   'missing' 帳本沒有、伺服器也沒確認 Storage 有這個檔（p_legacy_bytes 為 null）
--   'pending' 還在上傳中
--   'taken'   已經是別份酒譜的照片
-- p_legacy_bytes：伺服器確認 Storage 裡確實有這個檔案時帶入檔案大小，用來補登舊程式上傳的照片。
create or replace function public.winerun_photo_bind(
  p_path text, p_recipe_id uuid, p_legacy_bytes bigint
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  cur_recipe uuid;
  cur_status text;
  used_elsewhere boolean;
begin
  if p_path is null or p_recipe_id is null then
    raise exception 'winerun_photo_bind: invalid arguments';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('winerun_photo:' || p_path, 0));

  -- 別份酒譜（包含已軟刪除的）的 photo_url 是不是就是這張照片
  select exists (
    select 1 from public.recipes r
    where r.id <> p_recipe_id
      and r.photo_url is not null
      and right(r.photo_url, length(p_path) + 1) = '/' || p_path
  ) into used_elsewhere;

  select recipe_id, status into cur_recipe, cur_status
  from public.photo_uploads where path = p_path
  for update;

  if not found then
    if p_legacy_bytes is null then return 'missing'; end if;
    if used_elsewhere then return 'taken'; end if;
    insert into public.photo_uploads (path, bytes, ip_hash, recipe_id, status)
    values (p_path, greatest(p_legacy_bytes, 1), 'legacy', p_recipe_id, 'ready');
    return 'ok';
  end if;

  if cur_status <> 'ready' then return 'pending'; end if;
  if cur_recipe = p_recipe_id then return 'same'; end if;
  if cur_recipe is not null or used_elsewhere then return 'taken'; end if;

  update public.photo_uploads set recipe_id = p_recipe_id where path = p_path;
  return 'ok';
end $$;

-- ---------- 6) 權限：新表、函式都不給 anon / authenticated；函式只給 service_role ----------
revoke all on function public.winerun_rate_take(text, text, int, int) from public;
revoke all on function public.winerun_photo_reserve(text, text, bigint, int, int, bigint, bigint) from public;
revoke all on function public.winerun_photo_bind(text, uuid, bigint) from public;

do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on table public.recipe_secrets, public.photo_uploads, public.rate_events from %I', r);
      execute format('revoke all on function public.winerun_rate_take(text, text, int, int) from %I', r);
      execute format('revoke all on function public.winerun_photo_reserve(text, text, bigint, int, int, bigint, bigint) from %I', r);
      execute format('revoke all on function public.winerun_photo_bind(text, uuid, bigint) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.recipe_secrets, public.photo_uploads, public.rate_events to service_role;
    grant execute on function public.winerun_rate_take(text, text, int, int) to service_role;
    grant execute on function public.winerun_photo_reserve(text, text, bigint, int, int, bigint, bigint) to service_role;
    grant execute on function public.winerun_photo_bind(text, uuid, bigint) to service_role;
  end if;
end $$;

-- ---------- 7) bucket 限制：2MB、只收三種圖片 ----------
update storage.buckets
set file_size_limit    = 2 * 1024 * 1024,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'recipe-photos';

-- ---------- 8) 把既有照片補進帳本（有被酒譜用到的就綁上）----------
-- 只讀 storage.objects，不刪任何東西。只收「檔名格式和程式產生的一樣」的檔案。
insert into photo_uploads (path, bytes, ip_hash, recipe_id, status, created_at)
select o.name,
       case when (o.metadata ->> 'size') ~ '^[0-9]+$'
            then greatest((o.metadata ->> 'size')::bigint, 1) else 1 end,
       'legacy',
       (select r.id from recipes r
         where r.photo_url is not null
           and right(r.photo_url, length(o.name) + 1) = '/' || o.name
           and r.photo_url like '%/storage/v1/object/public/recipe-photos/%'
         order by (r.deleted_at is null) desc, r.created_at
         limit 1),
       'ready',
       coalesce(o.created_at, now())
from storage.objects o
where o.bucket_id = 'recipe-photos'
  and o.name ~ '^[A-Za-z0-9_.-]+$'
  and o.name not like '.%'
on conflict (path) do nothing;

-- 重跑時：帳本裡還沒綁定、但其實有酒譜在用的照片，補綁上（只動 recipe_id 為 null 的列）
update photo_uploads p
set recipe_id = (
  select r.id from recipes r
  where r.photo_url is not null
    and right(r.photo_url, length(p.path) + 1) = '/' || p.path
    and r.photo_url like '%/storage/v1/object/public/recipe-photos/%'
  order by (r.deleted_at is null) desc, r.created_at
  limit 1)
where p.recipe_id is null
  and p.status = 'ready'
  and exists (
    select 1 from recipes r
    where r.photo_url is not null
      and right(r.photo_url, length(p.path) + 1) = '/' || p.path
      and r.photo_url like '%/storage/v1/object/public/recipe-photos/%');

commit;

-- 執行後檢查：
-- select count(*) filter (where recipe_id is null) as orphans,
--        count(*) as total, pg_size_pretty(sum(bytes)::bigint) as size
-- from photo_uploads;
-- select policyname, qual from pg_policies where tablename = 'recipes';   -- 應為 (deleted_at IS NULL)
-- select file_size_limit, allowed_mime_types from storage.buckets where id = 'recipe-photos';
