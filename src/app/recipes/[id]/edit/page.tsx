"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRecipeAccess } from "@/hooks/useRecipeAccess";
import { PageHeader } from "@/components/PageHeader";
import { RecipeForm } from "@/components/RecipeForm";
import { Card } from "@/components/ui";
import { useRecipe } from "@/hooks/useRecipes";

export default function EditRecipePage() {
  return (
    <Suspense fallback={<p className="py-20 text-center text-zinc-400">載入中…</p>}>
      <EditRecipe />
    </Suspense>
  );
}

function EditRecipe() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { recipe, status } = useRecipe(id);
  const access = useRecipeAccess(id);
  const loading = status === "loading" || (!!recipe && !access.checked);

  return (
    <>
      <PageHeader title="編輯酒譜" back={{ href: `/recipes/${id}`, label: "返回" }} />
      {loading && <p className="py-20 text-center text-zinc-400">載入中…</p>}
      {status !== "loading" && !recipe && <Card className="text-center text-zinc-400">找不到這份酒譜</Card>}
      {/* 直接開網址但沒有權限：伺服器也會擋，這裡先說明清楚 */}
      {recipe && access.checked && !access.canEdit && (
        <Card className="flex flex-col gap-3 text-center text-zinc-400">
          <p>這支手機不能修改這份酒譜。</p>
          <p className="text-sm">只有建立這份酒譜的手機可以修改；舊酒譜請找主持人修改。</p>
          <Link href={`/recipes/${id}`} className="inline-flex min-h-11 items-center justify-center text-amber-300">
            回到酒譜
          </Link>
        </Card>
      )}
      {/* key 帶內容：酒譜被改過後再進來，表單會用最新內容重新開始 */}
      {recipe && access.checked && access.canEdit && (
        <RecipeForm key={JSON.stringify(recipe)} recipe={recipe} onSaved={() => router.replace(`/recipes/${id}`)} />
      )}
    </>
  );
}
