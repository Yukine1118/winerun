// 這支手機能不能修改某份酒譜：有這份酒譜的編輯鑰匙，或是管理員。
// 頁面會被 Next.js 保留（React Activity）：重新顯示時 effect 會重跑，所以每次回到頁面都會再查一次；
// 另外在切回 App（visibilitychange）時也再查一次。
"use client";

import { useCallback, useEffect, useState } from "react";
import { recipeToken } from "@/lib/session";

export async function fetchAdminStatus(): Promise<boolean> {
  try {
    const res = await fetch("/api/admin/me", { cache: "no-store" });
    if (!res.ok) return false;
    const data = (await res.json()) as { admin?: boolean };
    return data.admin === true;
  } catch {
    return false;
  }
}

/** 管理員狀態。admin 為 null 代表還在確認 */
export function useAdminStatus() {
  const [admin, setAdmin] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    const value = await fetchAdminStatus();
    setAdmin(value);
    return value;
  }, []);

  useEffect(() => {
    let alive = true;
    const check = () => {
      fetchAdminStatus().then((value) => {
        if (alive) setAdmin(value);
      });
    };
    check();
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return { admin, refresh };
}

/** 某份酒譜的修改權限。checked 為 false 代表還在確認 */
export function useRecipeAccess(recipeId: string) {
  const { admin } = useAdminStatus();
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);

  useEffect(() => {
    // localStorage 只能在瀏覽器讀，放在 effect 裡（伺服器預先產生的畫面先當作沒有）
    /* eslint-disable react-hooks/set-state-in-effect -- 讀取這支手機存的編輯鑰匙 */
    setToken(recipeToken(recipeId));
    setTokenChecked(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [recipeId]);

  const checked = tokenChecked && (token !== null || admin !== null);
  return { token, admin: admin === true, canEdit: !!token || admin === true, checked };
}
