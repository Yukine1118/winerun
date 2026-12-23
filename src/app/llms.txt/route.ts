import { llmsTxt } from "@/lib/site";

/** 網站根目錄的 /llms.txt：給語言模型看的純文字說明。 */
export function GET() {
  return new Response(llmsTxt(), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}
