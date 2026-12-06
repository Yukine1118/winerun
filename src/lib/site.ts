import type { Metadata } from "next";

/** 正式站網址。環境變數沒設時用這個，避免 canonical 指到預覽網域。 */
export const PRODUCTION_SITE_URL = "https://winerun-psi.vercel.app";

export const SITE_NAME = "酒精路跑";

export const SITE_DESCRIPTION = "和朋友一起玩的酒精路跑小幫手：分組、抽酒、酒譜、拉霸機";

const RECIPE_DETAIL_DESCRIPTION = "看一份酒譜的照片、基酒、材料和做法，可編輯或加進房間酒單。";
const RECIPE_EDIT_DESCRIPTION = "修改酒譜的名稱、基酒、材料、做法、備註和照片。";

/** 有固定網址、適合放進 sitemap 的頁面。房間和單筆酒譜網址不固定，不列在這裡。 */
export const PUBLIC_PAGES = [
  {
    path: "/",
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    changeFrequency: "monthly",
    priority: 1,
  },
  {
    path: "/recipes",
    title: "酒譜",
    description: "瀏覽、搜尋大家分享的酒譜，依基酒篩選，或新增一份自己的配方。",
    changeFrequency: "weekly",
    priority: 0.8,
  },
  {
    path: "/recipes/new",
    title: "新增酒譜",
    description: "填寫酒名、基酒、材料、做法和備註，也可以附上照片。",
    changeFrequency: "monthly",
    priority: 0.6,
  },
  {
    path: "/slot",
    title: "拉霸機",
    description: "從酒單或酒譜抽一款酒，或用基酒、軟飲、加料轉出隨機特調。",
    changeFrequency: "monthly",
    priority: 0.8,
  },
] as const;

export type PublicPath = (typeof PUBLIC_PAGES)[number]["path"];

/** 去掉尾端斜線。NEXT_PUBLIC_SITE_URL 沒設或空白時，回到正式站。 */
export function siteOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const raw = configured ? configured : PRODUCTION_SITE_URL;
  return raw.replace(/\/+$/, "");
}

/** 首頁不帶尾端斜線，其餘頁面為 origin + path。 */
export function absoluteUrl(path: string): string {
  const origin = siteOrigin();
  if (path === "/" || path === "") return origin;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${origin}${normalized}`;
}

const SHARE_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "酒精路跑：分組、抽酒、酒譜、拉霸機",
} as const;

export function pageMetadata(page: { title: string; description: string; path: string }): Metadata {
  const isHome = page.title === SITE_NAME;
  const fullTitle = isHome ? SITE_NAME : `${page.title}｜${SITE_NAME}`;
  // 內頁如果只寫字串標題，中間那層 layout 會把根層的 title template 吃掉，
  // 瀏覽器分頁就只剩「新增酒譜」。一律用 absolute，每一頁都自帶完整標題。
  // 圖片也要寫在這一層：子頁面一設定 openGraph，就不會繼承首頁檔案產生的 og:image。
  return {
    title: { absolute: fullTitle },
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: {
      type: "website",
      locale: "zh_TW",
      siteName: SITE_NAME,
      title: fullTitle,
      description: page.description,
      url: page.path,
      images: isHome ? undefined : [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description: page.description,
      images: isHome ? undefined : [SHARE_IMAGE.url],
    },
  };
}

export function metadataForPath(path: PublicPath): Metadata {
  const page = PUBLIC_PAGES.find((item) => item.path === path);
  if (!page) throw new Error(`未知的公開頁面：${path}`);
  return pageMetadata(page);
}

export function recipeDetailMetadata(id: string): Metadata {
  return pageMetadata({
    title: "酒譜內容",
    description: RECIPE_DETAIL_DESCRIPTION,
    path: `/recipes/${id}`,
  });
}

export function recipeEditMetadata(id: string): Metadata {
  return pageMetadata({
    title: "編輯酒譜",
    description: RECIPE_EDIT_DESCRIPTION,
    path: `/recipes/${id}/edit`,
  });
}

export function roomMetadata(code: string): Metadata {
  const normalized = code.trim().toUpperCase();
  return pageMetadata({
    title: `房間 ${normalized}`,
    description: `房間 ${normalized}：加入後一起分組、選酒，公布後看這一輪喝到哪一組的酒。`,
    path: `/room/${normalized}`,
  });
}

/** 首頁的結構化資料：網站本身，以及這支網頁小遊戲。 */
export function websiteJsonLd() {
  const url = absoluteUrl("/");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        name: SITE_NAME,
        url,
        description: SITE_DESCRIPTION,
        inLanguage: "zh-Hant",
      },
      {
        "@type": "WebApplication",
        name: SITE_NAME,
        url,
        description: SITE_DESCRIPTION,
        applicationCategory: "GameApplication",
        operatingSystem: "Web",
        inLanguage: "zh-Hant",
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "TWD",
        },
      },
    ],
  };
}

/** 給語言模型看的純文字說明，網址跟著 siteOrigin。 */
export function llmsTxt(): string {
  const pages = PUBLIC_PAGES.map(
    (page) => `- [${page.title}](${absoluteUrl(page.path)}): ${page.description}`,
  );
  return [
    `# ${SITE_NAME}`,
    "",
    `> ${SITE_DESCRIPTION}。開連結就能玩，不用登入。`,
    "",
    "朋友一起開房間、分組。每一輪各組選一種酒，公布後各組的酒會送給另一組喝。另外有共用酒譜，以及抽酒用的拉霸機。",
    "",
    "## 頁面",
    "",
    ...pages,
    "",
    "房間頁（/room/房間代碼）和單一酒譜（/recipes/編號、/recipes/編號/edit）網址會隨內容改變，沒有固定清單，所以上面沒有列。",
    "",
  ].join("\n");
}
