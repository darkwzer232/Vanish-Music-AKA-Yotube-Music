import { describe, expect, it } from "vitest";
import { fontFace } from "../src/lib/themes";

describe("fontFace", () => {
  it("leaves the font to the theme until one is chosen", () => {
    expect(fontFace("theme")).toBeNull();
    // What older versions stored for people who never opened the font list.
    expect(fontFace("Golos Text")).toBeNull();
  });
  it("a chosen font wins in every theme, Golos too", () => {
    expect(fontFace("Golos")).toContain("Golos Text Variable");
    expect(fontFace("JetBrains Mono")).toContain("JetBrains Mono Variable");
  });
});
