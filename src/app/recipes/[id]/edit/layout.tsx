import type { Metadata } from "next";
import { recipeEditMetadata } from "@/lib/site";

export async function generateMetadata({
  params,
}: LayoutProps<"/recipes/[id]/edit">): Promise<Metadata> {
  const { id } = await params;
  return recipeEditMetadata(id);
}

export default function EditRecipeLayout({ children }: LayoutProps<"/recipes/[id]/edit">) {
  return children;
}
