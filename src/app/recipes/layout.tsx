import type { Metadata } from "next";
import { metadataForPath } from "@/lib/site";

export const metadata: Metadata = metadataForPath("/recipes");

export default function RecipesLayout({ children }: LayoutProps<"/recipes">) {
  return children;
}
