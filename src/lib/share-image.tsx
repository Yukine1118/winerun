import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const shareImageAlt = "酒精路跑：分組、抽酒、酒譜、拉霸機";

export const shareImageSize = {
  width: 1200,
  height: 630,
};

export const shareImageContentType = "image/png";

/** 分享用橫幅：沿用現有酒杯圖示，配上站名。字型只含這張圖要用的字。 */
export async function createShareImage() {
  const [font, icon] = await Promise.all([
    readFile(join(process.cwd(), "src/assets/og-font.ttf")),
    readFile(join(process.cwd(), "public/icon-512.png")),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#09090b",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* next/og 只吃原生 img，不能用 next/image */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`data:image/png;base64,${icon.toString("base64")}`}
            width={340}
            height={340}
            alt=""
          />
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              marginLeft: 28,
              fontFamily: "Og",
            }}
          >
            <div style={{ display: "flex", fontSize: 92, color: "#fbbf24" }}>酒精路跑</div>
            <div style={{ display: "flex", marginTop: 18, fontSize: 36, color: "#a1a1aa" }}>
              分組・抽酒・酒譜・拉霸機
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...shareImageSize,
      fonts: [{ name: "Og", data: font, style: "normal", weight: 400 }],
    },
  );
}
