import type { Metadata } from "next";
import { roomMetadata } from "@/lib/site";

export async function generateMetadata({ params }: LayoutProps<"/room/[code]">): Promise<Metadata> {
  const { code } = await params;
  return roomMetadata(code);
}

export default function RoomLayout({ children }: LayoutProps<"/room/[code]">) {
  return children;
}
