import { describe, expect, it } from "vitest";
import { DEFAULT_CUSTOM, cleanCustom, customVars, decodeStyle, encodeStyle } from "../src/lib/themes";

describe("own styles", () => {
  it("round-trips through a share code", () => {
    const t = { ...DEFAULT_CUSTOM, base: "material" as const, bg: "#112233", corners: "square" as const, blur: 10 };
    expect(decodeStyle(encodeStyle(t))).toEqual(t);
  });

  it("rejects codes that are not styles", () => {
    expect(decodeStyle("hello")).toBeNull();
    expect(decodeStyle("VS1:!!!")).toBeNull();
  });

  it("clamps and drops unsafe values from pasted codes", () => {
    const t = cleanCustom({ base: "evil", bg: "red", blur: 999, dim: -1, wallpaper: 'https://x.com/a.jpg") ; background: url(http://y' });
    expect(t.base).toBe(DEFAULT_CUSTOM.base);
    expect(t.bg).toBe(DEFAULT_CUSTOM.bg);
    expect(t.blur).toBe(40);
    expect(t.dim).toBe(0);
    expect(t.wallpaper).toBe("");
  });

  it("keeps an https wallpaper and quotes it in CSS", () => {
    const v = customVars(cleanCustom({ wallpaper: "https://example.com/bg.jpg" }));
    expect(v["--wallpaper"]).toBe('url("https://example.com/bg.jpg")');
  });
});

describe("renamed themes", () => {
  it("reads the old Pixel base as Material You", () => {
    expect(cleanCustom({ base: "pixel" }).base).toBe("material");
  });
});
