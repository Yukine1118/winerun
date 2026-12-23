import { describe, expect, it } from "vitest";
import { isUuid, optionalUuid } from "./uuid";

const ID = "3f2b8c1e-9d4a-4b7e-8c2f-1a2b3c4d5e6f";

describe("isUuid", () => {
  it("接受標準 UUID（大小寫都可以）", () => {
    expect(isUuid(ID)).toBe(true);
    expect(isUuid(ID.toUpperCase())).toBe(true);
  });

  it("拒絕非字串、空字串與格式不對的值", () => {
    for (const bad of [undefined, null, 123, {}, "", "abc", `${ID}x`, ` ${ID}`, "../etc/passwd"]) {
      expect(isUuid(bad)).toBe(false);
    }
  });
});

describe("optionalUuid", () => {
  it("格式正確就原樣回傳，其他回傳 null", () => {
    expect(optionalUuid(ID)).toBe(ID);
    expect(optionalUuid("")).toBeNull();
    expect(optionalUuid("not-a-uuid")).toBeNull();
    expect(optionalUuid(undefined)).toBeNull();
  });
});
