// 測試用的假 Supabase client：記憶體裡的資料表、RPC（照 002 的 SQL 邏輯）、Storage。
// 只實作這次 API 用到的 PostgREST 語法。不會連任何遠端服務。
import { randomUUID } from "node:crypto";

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type Result = { data: unknown; error: DbError | null; count?: number | null };

const TABLES = ["recipes", "recipe_secrets", "photo_uploads", "rate_events", "rooms", "room_secrets"] as const;

export interface FakeOptions {
  /** 模擬「還沒執行 002」：表名、"column:deleted_at"、"rpc:<函式名>" */
  missing?: string[];
}

export class FakeSupabase {
  tables: Record<string, Row[]> = Object.fromEntries(TABLES.map((t) => [t, []]));
  files = new Map<string, { size: number; contentType?: string; data?: Buffer }>();
  missing: Set<string>;
  failStorageRemove = false;
  rpcCalls: { name: string; args: Row }[] = [];
  /** 每次 `.in(col, values)` 的紀錄（檢查有沒有分塊） */
  inCalls: InCall[] = [];
  /** 回傳 true 就讓這個查詢失敗（模擬其中一塊出錯） */
  failWhen: ((q: QueryInfo) => boolean) | null = null;
  private nextRateId = 1;

  constructor(opts: FakeOptions = {}) {
    this.missing = new Set(opts.missing ?? []);
  }

  // ---------- PostgREST ----------
  from(table: string) {
    return new Query(this, table);
  }

  async rpc(name: string, args: Row): Promise<Result> {
    this.rpcCalls.push({ name, args });
    if (this.missing.has(`rpc:${name}`)) {
      return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
    }
    const fn = (this as unknown as Record<string, (a: Row) => unknown>)[`rpc_${name}`];
    if (!fn) return { data: null, error: { code: "PGRST202", message: `no function ${name}` } };
    return { data: fn.call(this, args), error: null };
  }

  private countRate(kind: string, key: string, seconds: number) {
    const since = Date.now() - seconds * 1000;
    return this.tables.rate_events.filter(
      (r) => r.kind === kind && r.key_hash === key && new Date(String(r.created_at)).getTime() > since,
    ).length;
  }

  addRateEvent(kind: string, key: string, createdAt = new Date().toISOString()) {
    const id = this.nextRateId++;
    this.tables.rate_events.push({ id, kind, key_hash: key, created_at: createdAt });
    return id;
  }

  rpc_winerun_rate_take(a: Row) {
    if (this.countRate(String(a.p_kind), String(a.p_key_hash), Number(a.p_window_seconds)) >= Number(a.p_limit)) {
      return null;
    }
    return this.addRateEvent(String(a.p_kind), String(a.p_key_hash));
  }

  rpc_winerun_photo_reserve(a: Row) {
    const ip = String(a.p_ip_hash);
    if (this.countRate("photo_upload", ip, 3600) >= Number(a.p_ip_hour_limit)) return "ip_hour";
    if (this.countRate("photo_upload", ip, 86400) >= Number(a.p_ip_day_limit)) return "ip_day";
    const dayAgo = Date.now() - 86400_000;
    const sum = (rows: Row[]) => rows.reduce((s, r) => s + Number(r.bytes), 0);
    const reserve = Number(a.p_reserve_bytes);
    const dayRows = this.tables.photo_uploads.filter((r) => new Date(String(r.created_at)).getTime() > dayAgo);
    if (sum(dayRows) + reserve > Number(a.p_site_day_bytes)) return "site_day";
    if (sum(this.tables.photo_uploads) + reserve > Number(a.p_site_total_bytes)) return "site_total";
    this.addRateEvent("photo_upload", ip);
    this.tables.photo_uploads.push({
      path: a.p_path,
      bytes: reserve,
      ip_hash: ip,
      recipe_id: null,
      status: "pending",
      created_at: new Date().toISOString(),
    });
    return "ok";
  }

  rpc_winerun_photo_bind(a: Row) {
    const path = String(a.p_path);
    const recipeId = String(a.p_recipe_id);
    const usedElsewhere = this.tables.recipes.some(
      (r) => r.id !== recipeId && typeof r.photo_url === "string" && r.photo_url.endsWith(`/${path}`),
    );
    const row = this.tables.photo_uploads.find((r) => r.path === path);
    if (!row) {
      if (a.p_legacy_bytes === null || a.p_legacy_bytes === undefined) return "missing";
      if (usedElsewhere) return "taken";
      this.tables.photo_uploads.push({
        path,
        bytes: Math.max(1, Number(a.p_legacy_bytes)),
        ip_hash: "legacy",
        recipe_id: recipeId,
        status: "ready",
        created_at: new Date().toISOString(),
      });
      return "ok";
    }
    if (row.status !== "ready") return "pending";
    if (row.recipe_id === recipeId) return "same";
    if (row.recipe_id || usedElsewhere) return "taken";
    row.recipe_id = recipeId;
    return "ok";
  }

  // ---------- Storage ----------
  storage = {
    from: (bucket: string) => {
      void bucket;
      return {
        upload: async (path: string, data: Buffer, opts: { contentType?: string }) => {
          if (this.files.has(path)) return { data: null, error: { message: "exists" } };
          this.files.set(path, { size: data.length, contentType: opts.contentType, data });
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          if (this.failStorageRemove) return { data: null, error: { message: "storage down" } };
          for (const p of paths) this.files.delete(p);
          return { data: paths.map((name) => ({ name })), error: null };
        },
        info: async (path: string) => {
          const f = this.files.get(path);
          return f ? { data: { size: f.size }, error: null } : { data: null, error: { message: "not found" } };
        },
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/recipe-photos/${path}` },
        }),
      };
    },
  };

  // ---------- 外鍵 ----------
  onRecipeDeleted(id: unknown) {
    this.tables.recipe_secrets = this.tables.recipe_secrets.filter((r) => r.recipe_id !== id);
    for (const p of this.tables.photo_uploads) if (p.recipe_id === id) p.recipe_id = null;
  }
}

type Filter = (row: Row) => boolean;
export interface InCall {
  table: string;
  column: string;
  values: unknown[];
}
export interface QueryInfo {
  table: string;
  action: "select" | "insert" | "update" | "delete";
  inValues: Record<string, unknown[]>;
}

class Query implements PromiseLike<Result> {
  private action: "select" | "insert" | "update" | "delete" = "select";
  private payload: Row | Row[] | null = null;
  private filters: Filter[] = [];
  private returning = false;
  private singleMode: "one" | "maybe" | null = null;
  private head = false;
  private wantCount = false;
  private limitN: number | null = null;
  private orderBy: { col: string; asc: boolean } | null = null;
  private mentions: string[] = [];
  private inValues: Record<string, unknown[]> = {};

  constructor(
    private db: FakeSupabase,
    private table: string,
  ) {}

  select(cols = "*", opts: { count?: string; head?: boolean } = {}) {
    this.mentions.push(cols);
    if (this.action === "select") {
      this.head = !!opts.head;
      this.wantCount = !!opts.count;
    } else {
      this.returning = true;
    }
    return this;
  }
  insert(v: Row | Row[]) {
    this.action = "insert";
    this.payload = v;
    this.mentions.push(...Object.keys(Array.isArray(v) ? (v[0] ?? {}) : v));
    return this;
  }
  update(v: Row) {
    this.action = "update";
    this.payload = v;
    this.mentions.push(...Object.keys(v));
    return this;
  }
  delete(opts: { count?: string } = {}) {
    this.action = "delete";
    this.wantCount = !!opts.count;
    return this;
  }
  eq(c: string, v: unknown) {
    this.mentions.push(c);
    this.filters.push((r) => r[c] === v);
    return this;
  }
  neq(c: string, v: unknown) {
    this.mentions.push(c);
    this.filters.push((r) => r[c] !== v);
    return this;
  }
  is(c: string, v: null) {
    this.mentions.push(c);
    this.filters.push((r) => (r[c] ?? null) === v);
    return this;
  }
  not(c: string, op: string, v: null) {
    this.mentions.push(c);
    if (op !== "is") throw new Error("fake: only not(col, 'is', null)");
    this.filters.push((r) => (r[c] ?? null) !== v);
    return this;
  }
  in(c: string, vs: unknown[]) {
    this.mentions.push(c);
    this.inValues[c] = [...vs];
    this.db.inCalls.push({ table: this.table, column: c, values: [...vs] });
    this.filters.push((r) => vs.includes(r[c]));
    return this;
  }
  lt(c: string, v: string | number) {
    this.mentions.push(c);
    this.filters.push((r) => r[c] !== null && r[c] !== undefined && String(r[c]) < String(v));
    return this;
  }
  order(c: string, o: { ascending?: boolean } = {}) {
    this.orderBy = { col: c, asc: o.ascending !== false };
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  maybeSingle() {
    this.singleMode = "maybe";
    return this;
  }
  single() {
    this.singleMode = "one";
    return this;
  }

  then<A = Result, B = never>(
    ok?: ((v: Result) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, fail);
  }

  private missingError(): DbError | null {
    if (this.db.missing.has(this.table)) {
      return { code: "PGRST205", message: `Could not find the table 'public.${this.table}' in the schema cache` };
    }
    if (this.table === "recipes" && this.db.missing.has("column:deleted_at")) {
      if (this.mentions.some((m) => m.includes("deleted_at"))) {
        return { code: "42703", message: "column recipes.deleted_at does not exist" };
      }
    }
    return null;
  }

  private run(): Result {
    const err = this.missingError();
    if (err) return { data: null, error: err };
    if (this.db.failWhen?.({ table: this.table, action: this.action, inValues: this.inValues })) {
      return { data: null, error: { code: "XX000", message: "injected failure" } };
    }
    const rows = this.db.tables[this.table];
    const match = (r: Row) => this.filters.every((f) => f(r));
    let out: Row[];

    if (this.action === "insert") {
      const items = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
      out = items.map((item) => {
        const row: Row = { ...item };
        if (this.table === "recipes") {
          row.id ??= randomUUID();
          row.created_at ??= new Date().toISOString();
          if (!this.db.missing.has("column:deleted_at")) row.deleted_at ??= null;
        }
        if (this.table === "recipe_secrets" && rows.some((r) => r.recipe_id === row.recipe_id)) {
          throw new Error("duplicate");
        }
        rows.push(row);
        return row;
      });
    } else if (this.action === "update") {
      out = rows.filter(match);
      for (const r of out) Object.assign(r, this.payload);
    } else if (this.action === "delete") {
      out = rows.filter(match);
      this.db.tables[this.table] = rows.filter((r) => !match(r));
      if (this.table === "recipes") for (const r of out) this.db.onRecipeDeleted(r.id);
    } else {
      out = rows.filter(match);
      if (this.orderBy) {
        const { col, asc } = this.orderBy;
        out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
      }
      if (this.limitN !== null) out = out.slice(0, this.limitN);
    }

    const count = this.wantCount ? out.length : null;
    if (this.action !== "select" && !this.returning) return { data: null, error: null, count };
    if (this.head) return { data: null, error: null, count };
    const copies = out.map((r) => ({ ...r }));
    if (this.singleMode) {
      if (copies.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
      if (copies.length === 0 && this.singleMode === "one") {
        return { data: null, error: { code: "PGRST116", message: "no rows" } };
      }
      return { data: copies[0] ?? null, error: null, count };
    }
    return { data: copies, error: null, count };
  }
}
