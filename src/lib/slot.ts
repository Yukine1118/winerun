// 拉霸機的純邏輯：抽選、鎖定、自訂清單
import { BASE_SPIRITS } from "./recipe";
import type { Ingredient } from "./types";

export interface ReelConfig {
  label: string;
  items: string[];
}

/** 進階版的預設轉輪：超商買得到的東西（每個人可以在自己手機上改） */
export const DEFAULT_REELS: ReelConfig[] = [
  {
    label: "基酒",
    items: [
      "角瓶威士忌",
      "尊美醇威士忌",
      "英人琴酒",
      "野格",
      "Choya梅酒",
      "月桂冠清酒",
      "高粱／大麴",
      "韓國燒酒",
      "貝禮詩奶酒",
      "白蘭姆酒",
    ],
  },
  {
    label: "軟飲",
    items: [
      "冬瓜茶",
      "黑松沙士",
      "蘋果西打",
      "雪碧",
      "CC Lemon",
      "氣泡水",
      "無糖濃綠茶",
      "楊桃汁",
      "酸梅湯",
      "原味Red Bull",
      "無糖Red Bull",
      "火龍果Red Bull",
    ],
  },
  {
    // 冰品和下酒的 Pairing 也放這裡
    label: "加料／下酒",
    items: [
      "冰塊杯加滿",
      "葡萄果實冰",
      "巧克力酷繽沙",
      "冬瓜檸檬冰沙",
      "芒果冰沙",
      "河馬巧克力（配著吃）",
      "鐵蛋（配著吃）",
      "什麼都不加",
    ],
  },
];

/** 酒單和酒譜都還是空的時候，基本版先用這些超商特調 */
export const CLASSIC_DRINKS: string[] = [
  "角瓶威士忌＋冬瓜茶",
  "Choya梅酒＋氣泡水",
  "野格＋黑松沙士",
  "英人琴酒＋雪碧",
  "月桂冠清酒＋蘋果西打",
  "高粱＋CC Lemon",
  "琴酒＋楊桃汁＋無糖紅牛",
  "高粱＋酸梅湯＋無糖紅牛",
  "野格＋濃綠茶＋原味紅牛",
  "龍舌蘭＋檸檬飲＋火龍果紅牛",
  "貝禮詩奶酒＋無糖綠茶",
  "韓國燒酒＋啤酒（燒啤）",
  "蜂蜜威士忌＋冬瓜檸檬冰沙",
  "高粱＋葡萄果實冰",
  "愛爾蘭威士忌＋巧克力酷繽沙",
];

export const MAX_REEL_ITEMS = 30;
export const MAX_ITEM_LENGTH = 20;

export function pickRandom<T>(items: readonly T[], random: () => number = Math.random): T {
  if (items.length === 0) throw new Error("清單是空的，沒有東西可以抽");
  return items[Math.floor(random() * items.length)];
}

/**
 * 轉一次：沒鎖定的轉輪重新抽，鎖定的保持原樣。
 * 還沒有結果（null）的轉輪就算鎖定也會抽；清單是空的轉輪結果是 null。
 */
export function spinReels(
  reels: readonly (readonly string[])[],
  current: readonly (string | null)[],
  locked: readonly boolean[],
  random: () => number = Math.random,
): (string | null)[] {
  return reels.map((items, i) => {
    if (items.length === 0) return null;
    const previous = current[i] ?? null;
    if (locked[i] && previous !== null && items.includes(previous)) return previous;
    return pickRandom(items, random);
  });
}

/** 把「一行一個」的文字整理成清單：去空白、去重複、限制長度與數量 */
export function parseItems(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const item = line.trim().slice(0, MAX_ITEM_LENGTH);
    if (item) seen.add(item);
    if (seen.size >= MAX_REEL_ITEMS) break;
  }
  return [...seen];
}

/** 合併多個來源的酒名，去掉重複（保留第一次出現的順序） */
export function mergeNames(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat().map((n) => n.trim()).filter(Boolean))];
}

/** 「琴酒 + 通寧水 + 檸檬片」 */
export function comboName(values: readonly (string | null)[]): string {
  return values.filter((v): v is string => Boolean(v)).join(" + ");
}

/** 品牌名稱裡的關鍵字 → 酒譜的基酒分類（照順序比對，先比到的算） */
const SPIRIT_KEYWORDS: [string, string][] = [
  ["奶酒", "利口酒"],
  ["梅酒", "利口酒"],
  ["野格", "利口酒"],
  ["威士忌", "威士忌"],
  ["琴酒", "琴酒"],
  ["伏特加", "伏特加"],
  ["蘭姆", "蘭姆酒"],
  ["龍舌蘭", "龍舌蘭"],
  ["白蘭地", "白蘭地"],
  ["清酒", "清酒／燒酎"],
  ["燒酒", "清酒／燒酎"],
  ["燒酎", "清酒／燒酎"],
  ["啤酒", "啤酒"],
  ["葡萄酒", "葡萄酒"],
];

/** 從酒名猜基酒分類，猜不到就回傳空字串（例如「角瓶威士忌」→「威士忌」） */
export function guessBaseSpirit(name: string): string {
  if ((BASE_SPIRITS as readonly string[]).includes(name)) return name;
  return SPIRIT_KEYWORDS.find(([keyword]) => name.includes(keyword))?.[1] ?? "";
}

/** 把抽到的組合轉成酒譜草稿（第一個轉輪當基酒） */
export function comboToRecipeDraft(values: readonly (string | null)[]): {
  name: string;
  base_spirit: string;
  ingredients: Ingredient[];
} {
  const parts = values.filter((v): v is string => Boolean(v));
  const first = values[0] ?? "";
  return {
    name: comboName(values).slice(0, 40),
    base_spirit: guessBaseSpirit(first),
    ingredients: parts.map((name) => ({ name, amount: "" })),
  };
}

/** 讀取存在手機裡的自訂轉輪；格式不對就用預設值 */
export function loadReels(raw: string | null): ReelConfig[] {
  if (!raw) return DEFAULT_REELS;
  try {
    const saved = JSON.parse(raw) as unknown;
    if (!Array.isArray(saved) || saved.length !== DEFAULT_REELS.length) return DEFAULT_REELS;
    return DEFAULT_REELS.map((reel, i) => ({
      label: reel.label,
      items: Array.isArray(saved[i])
        ? parseItems(saved[i].filter((x: unknown) => typeof x === "string").join("\n"))
        : reel.items,
    }));
  } catch {
    return DEFAULT_REELS;
  }
}
