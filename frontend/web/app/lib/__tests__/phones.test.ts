import { describe, it, expect } from "vitest";
import { maskRuPhone, toCanonicalPhone } from "../model/domain/phones";

describe("maskRuPhone (#651: live-typing mask)", () => {
  it("formats a full +7 number in the AsYouType form", () => {
    expect(maskRuPhone("+79991234567")).toBe("+7 999 123-45-67");
  });

  it("keeps a non-RU country code (does not force +7)", () => {
    expect(maskRuPhone("+375291234567")).toMatch(/^\+375 /);
  });

  it("auto-prepends +7 for a leading 7", () => {
    expect(maskRuPhone("79991234567")).toBe("+7 999 123-45-67");
  });

  it("keeps the «8 …» form for a leading 8", () => {
    expect(maskRuPhone("89991234567")).toBe("8 999 123-45-67");
  });

  it("caps the 8-form national part at 10 digits", () => {
    expect(maskRuPhone("89991234567899")).toBe("8 999 123-45-67");
  });

  it("caps the +7-form at 11 digits after the plus", () => {
    expect(maskRuPhone("+79991234567899")).toBe("+7 999 123-45-67");
  });

  it("strips punctuation before parsing", () => {
    expect(maskRuPhone("+7 (999) 123-45-67")).toBe("+7 999 123-45-67");
  });

  it("auto-prepends +7 for a national-typed start (9…)", () => {
    expect(maskRuPhone("999")).toMatch(/^\+7 9/);
  });

  it("returns an empty string for empty input", () => {
    expect(maskRuPhone("")).toBe("");
  });
});

describe("toCanonicalPhone (#593, untouched)", () => {
  it("still canonicalizes a valid RU number", () => {
    expect(toCanonicalPhone("+7 (999) 123-45-67")).toBe("+79991234567");
  });
});
