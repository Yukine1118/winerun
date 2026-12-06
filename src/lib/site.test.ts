import { afterEach, describe, expect, it } from "vitest";
import {
  PRODUCTION_SITE_URL,
  PUBLIC_PAGES,
  SITE_DESCRIPTION,
  SITE_NAME,
  absoluteUrl,
  llmsTxt,
  metadataForPath,
  pageMetadata,
  recipeDetailMetadata,
  recipeEditMetadata,
  roomMetadata,
  siteOrigin,
  websiteJsonLd,
} from "./site";

const originalSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;

afterEach(() => {
  if (originalSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = originalSiteUrl;
});

describe("siteOrigin", () => {
  it("沒設定時用正式站，並去掉尾端斜線", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(siteOrigin()).toBe(PRODUCTION_SITE_URL);
    process.env.NEXT_PUBLIC_SITE_URL = "https://example.test/";
    expect(siteOrigin()).toBe("https://example.test");
    process.env.NEXT_PUBLIC_SITE_URL = "   ";
    expect(siteOrigin()).toBe(PRODUCTION_SITE_URL);
  });
});

describe("absoluteUrl", () => {
  it("首頁不帶尾端斜線，其餘頁面接在網域後面", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(absoluteUrl("/")).toBe(PRODUCTION_SITE_URL);
    expect(absoluteUrl("/recipes")).toBe(`${PRODUCTION_SITE_URL}/recipes`);
    expect(absoluteUrl("/slot")).toBe(`${PRODUCTION_SITE_URL}/slot`);
  });
});

describe("公開頁面文案", () => {
  it("每頁的標題和描述都不一樣，而且不是空白", () => {
    const titles = PUBLIC_PAGES.map((page) => page.title);
    const descriptions = PUBLIC_PAGES.map((page) => page.description);
    expect(new Set(titles).size).toBe(titles.length);
    expect(new Set(descriptions).size).toBe(descriptions.length);
    for (const page of PUBLIC_PAGES) {
      expect(page.title.length).toBeGreaterThan(0);
      expect(page.description.length).toBeGreaterThan(0);
      expect(page.description).not.toBe(page.title);
    }
  });

  it("內頁描述和首頁不同", () => {
    for (const page of PUBLIC_PAGES) {
      if (page.path === "/") continue;
      expect(page.description).not.toBe(SITE_DESCRIPTION);
      expect(page.title).not.toBe(SITE_NAME);
    }
  });
});

describe("pageMetadata", () => {
  it("首頁標題不重複站名，內頁標題會接上站名", () => {
    const home = pageMetadata(PUBLIC_PAGES[0]);
    expect(home.title).toEqual({ absolute: SITE_NAME });
    expect(home.alternates).toEqual({ canonical: "/" });
    expect(home.openGraph).toMatchObject({ title: SITE_NAME, url: "/" });

    const recipes = metadataForPath("/recipes");
    expect(recipes.title).toEqual({ absolute: "酒譜｜酒精路跑" });
    expect(recipes.description).not.toBe(SITE_DESCRIPTION);
    expect(recipes.openGraph).toMatchObject({
      title: "酒譜｜酒精路跑",
      url: "/recipes",
      images: [{ url: "/opengraph-image", width: 1200, height: 630 }],
    });
    expect(recipes.twitter).toMatchObject({
      card: "summary_large_image",
      title: "酒譜｜酒精路跑",
      images: ["/opengraph-image"],
    });
  });

  it("酒譜內頁和房間各自有 canonical", () => {
    expect(recipeDetailMetadata("abc").alternates).toEqual({ canonical: "/recipes/abc" });
    expect(recipeEditMetadata("abc").alternates).toEqual({ canonical: "/recipes/abc/edit" });
    const room = roomMetadata(" ab2c ");
    expect(room.title).toEqual({ absolute: "房間 AB2C｜酒精路跑" });
    expect(room.alternates).toEqual({ canonical: "/room/AB2C" });
    expect(room.description).not.toBe(SITE_DESCRIPTION);
  });
});

describe("websiteJsonLd", () => {
  it("首頁同時描述網站和網頁應用", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const data = websiteJsonLd();
    expect(data["@context"]).toBe("https://schema.org");
    expect(data["@graph"].map((item) => item["@type"])).toEqual(["WebSite", "WebApplication"]);
    expect(data["@graph"][0]).toMatchObject({
      name: SITE_NAME,
      url: PRODUCTION_SITE_URL,
      inLanguage: "zh-Hant",
    });
    expect(data["@graph"][1]).toMatchObject({
      applicationCategory: "GameApplication",
      operatingSystem: "Web",
    });
  });
});

describe("llmsTxt", () => {
  it("用純文字列出公開頁，網址指向正式站", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const text = llmsTxt();
    expect(text.startsWith(`# ${SITE_NAME}`)).toBe(true);
    expect(text).not.toContain("<");
    for (const page of PUBLIC_PAGES) {
      expect(text).toContain(absoluteUrl(page.path));
      expect(text).toContain(page.description);
    }
    expect(text).toContain("/room/");
    expect(text).toContain("/recipes/");
  });
});
