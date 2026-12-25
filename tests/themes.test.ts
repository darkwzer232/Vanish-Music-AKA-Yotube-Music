import { describe, expect, it } from "vitest";
import { DEFAULT_CUSTOM, THEMES, cleanCustom, customVars, decodeStyle, encodeStyle, isGlass, isLightFrame } from "../src/lib/themes";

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

describe("what a theme is", () => {
  const own = (over: object) => ({ theme: "custom" as const, customTheme: { ...DEFAULT_CUSTOM, ...over } });

  it("offers every theme as a base for an own style", () => {
    for (const th of THEMES) expect(cleanCustom({ base: th.id }).base).toBe(th.id);
  });

  it("finds glass in the theme and in own styles built on it", () => {
    expect(isGlass({ theme: "liquid-glass", customTheme: DEFAULT_CUSTOM })).toBe(true);
    expect(isGlass({ theme: "hi-fi", customTheme: DEFAULT_CUSTOM })).toBe(false);
    expect(isGlass(own({ base: "liquid-glass" }))).toBe(true);
    expect(isGlass(own({ base: "hi-fi" }))).toBe(false);
  });

  it("asks for dark system icons only over a light frame", () => {
    const light = THEMES.filter((th) => isLightFrame({ theme: th.id, customTheme: DEFAULT_CUSTOM })).map((th) => th.id);
    expect(light.sort()).toEqual(["alabaster-light", "hi-fi"]);
    expect(isLightFrame(own({ base: "material", bg: "#ffffff" }))).toBe(true);
    expect(isLightFrame(own({ base: "material", bg: "#101010" }))).toBe(false);
    expect(isLightFrame(own({ base: "hi-fi", bg: "#101010" }))).toBe(true);
  });
});
