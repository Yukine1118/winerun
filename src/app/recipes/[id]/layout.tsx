import type { Metadata } from "next";
import { recipeDetailMetadata } from "@/lib/site";

export async function generateMetadata({ params }: LayoutProps<"/recipes/[id]">): Promise<Metadata> {
  const { id } = await params;
  return recipeDetailMetadata(id);
}

export default function RecipeDetailLayout({ children }: LayoutProps<"/recipes/[id]">) {
  return children;
}
