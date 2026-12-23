import type { Metadata, Viewport } from "next";
import { SITE_NAME, metadataForPath, siteOrigin } from "@/lib/site";
import "./globals.css";

const home = metadataForPath("/");

export const metadata: Metadata = {
  ...home,
  metadataBase: new URL(siteOrigin()),
  title: {
    default: SITE_NAME,
    template: `%s｜${SITE_NAME}`,
  },
  appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-Hant" className="h-full antialiased">
      <body className="min-h-full">
        {/* 四周留白要避開 iPhone 的動態島／瀏海和底部橫條（從主畫面開啟時畫面會延伸到最頂端；橫拿時瀏海在左右） */}
        <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-4 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] pt-[max(1.5rem,calc(env(safe-area-inset-top)+0.75rem))] pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))]">
          {children}
        </main>
      </body>
    </html>
  );
}
