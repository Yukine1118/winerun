"use client";

// 管理員頁：輸入密碼登入（HttpOnly cookie，30 天），列出已刪除的酒譜並可救回。
// 頁面會被 Next.js 保留（React Activity）：重新顯示時 effect 會重跑，管理員狀態和清單都會重新查。
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { Button, Card, ErrorText, Input } from "@/components/ui";
import { fetchAdminStatus } from "@/hooks/useRecipeAccess";
import { callApi } from "@/lib/apiClient";

interface DeletedRecipe {
  id: string;
  name: string;
  base_spirit: string;
  created_by: string;
  deleted_at: string;
}

const KEEP_DAYS = 30;

function daysLeft(deletedAt: string): number {
  const ms = new Date(deletedAt).getTime() + KEEP_DAYS * 24 * 60 * 60 * 1000 - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

async function fetchDeleted(): Promise<DeletedRecipe[]> {
  const res = await fetch("/api/admin/recipes", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `讀取失敗（${res.status}）`);
  return (data as { recipes: DeletedRecipe[] }).recipes;
}

export default function RecipeAdminPage() {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [deleted, setDeleted] = useState<DeletedRecipe[] | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const isAdmin = await fetchAdminStatus();
    setAdmin(isAdmin);
    if (!isAdmin) {
      setDeleted(null);
      return;
    }
    try {
      setDeleted(await fetchDeleted());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 每次頁面顯示都重新確認管理員狀態
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  async function login(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await callApi("/api/admin/login", { password });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      // 不論成功失敗都清掉密碼、解除忙碌（頁面會被保留，回來時不能還留著）
      setPassword("");
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    setError(null);
    try {
      await callApi("/api/admin/logout");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function restore(r: DeletedRecipe) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await callApi(`/api/admin/recipes/${r.id}/restore`);
      setNotice(`已救回「${r.name}」`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="酒譜管理" back={{ href: "/recipes", label: "酒譜" }} />

      {admin === null && <p className="py-20 text-center text-zinc-400">確認中…</p>}

      {admin === false && (
        <form onSubmit={login} className="flex flex-col gap-3">
          <Card className="flex flex-col gap-3">
            <p className="text-sm text-zinc-400">
              輸入管理員密碼後，這支手機可以修改、刪除所有酒譜，並救回 {KEEP_DAYS} 天內刪除的酒譜。
            </p>
            <Input
              type="password"
              autoComplete="current-password"
              aria-label="管理員密碼"
              placeholder="管理員密碼"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Card>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={busy || !password}>
            {busy ? "登入中…" : "登入"}
          </Button>
        </form>
      )}

      {admin === true && (
        <>
          <Card className="flex items-center justify-between gap-3">
            <span className="text-sm text-emerald-300">✅ 已登入管理員</span>
            <Button variant="ghost" disabled={busy} onClick={logout}>
              登出
            </Button>
          </Card>

          <h2 className="mt-2 font-bold">已刪除的酒譜</h2>
          <p className="text-xs text-zinc-500">刪除超過 {KEEP_DAYS} 天會被自動永久刪除。</p>
          {notice && <p className="text-sm text-emerald-300">{notice}</p>}
          <ErrorText>{error}</ErrorText>
          {deleted === null && <p className="py-10 text-center text-zinc-400">載入中…</p>}
          {deleted?.length === 0 && <Card className="text-center text-zinc-400">沒有已刪除的酒譜</Card>}
          {deleted?.map((r) => (
            <Card key={r.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-semibold">{r.name}</p>
                <p className="text-xs text-zinc-500">
                  {[r.base_spirit, r.created_by && `by ${r.created_by}`, `剩 ${daysLeft(r.deleted_at)} 天`]
                    .filter(Boolean)
                    .join("｜")}
                </p>
              </div>
              <Button variant="secondary" className="shrink-0" disabled={busy} onClick={() => restore(r)}>
                救回
              </Button>
            </Card>
          ))}
          <Link href="/recipes" className="inline-flex min-h-11 items-center justify-center text-amber-300">
            回到酒譜（登入後可以直接修改、刪除任何酒譜）
          </Link>
        </>
      )}
    </>
  );
}
