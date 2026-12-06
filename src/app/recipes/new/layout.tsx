import type { Metadata } from "next";
import { metadataForPath } from "@/lib/site";

export const metadata: Metadata = metadataForPath("/recipes/new");

export default function NewRecipeLayout({ children }: LayoutProps<"/recipes/new">) {
  return children;
}
