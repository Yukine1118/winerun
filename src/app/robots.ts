import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/site";

/** 允許檢索整站，並指出 sitemap 的位置。 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
    },
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}
