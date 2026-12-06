import type { Metadata } from "next";
import { metadataForPath } from "@/lib/site";

export const metadata: Metadata = metadataForPath("/slot");

export default function SlotLayout({ children }: LayoutProps<"/slot">) {
  return children;
}
