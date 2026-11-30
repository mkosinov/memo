import { describe, it, expect } from "vitest";
import { toCanonicalPhone } from "../src/index";

// GH #649: the package's toCanonicalPhone — the web #593 helper EXTENDED:
// the allowlist check keys off the PARSED country (not a hardcoded RU), the
// curated dictionary acts as the allowlist, and anything outside it → null.
// RU and KZ share the +7 calling code — each resolves by the parsed country.

describe("toCanonicalPhone (parsed country + dictionary allowlist)", () => {
  it("passes through an already-canonical number", () => {
    expect(toCanonicalPhone("+79991234567")).toBe("+79991234567");
  });

  it("canonicalizes a formatted RU number to E.164", () => {
    expect(toCanonicalPhone("+7 (999) 123-45-67")).toBe("+79991234567");
  });

  it("canonicalizes a national 8-prefixed number", () => {
    expect(toCanonicalPhone("8 (999) 123-45-67")).toBe("+79991234567");
  });

  it("resolves a KZ +7 number by the parsed country (RU/KZ ambiguity)", () => {
    expect(toCanonicalPhone("+77011234567")).toBe("+77011234567");
    expect(toCanonicalPhone("+7 (701) 123 45 67")).toBe("+77011234567");
  });

  it("resolves a RU +7 number as RU (the shared code never forces KZ)", () => {
    expect(toCanonicalPhone("+79996531803")).toBe("+79996531803");
  });

  it("returns null for garbage (no network call — server 422 is the backstop)", () => {
    expect(toCanonicalPhone("12345")).toBeNull();
    expect(toCanonicalPhone("")).toBeNull();
  });

  it("returns null for a VALID number outside the dictionary (allowlist, not validity)", () => {
    // +1 415 555 2671 — a valid US number; US is not in the curated list.
    expect(toCanonicalPhone("+14155552671")).toBeNull();
    expect(toCanonicalPhone("+1 415 555 2671")).toBeNull();
  });
});
