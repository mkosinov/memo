import { describe, it, expect } from "vitest";
import { CONTACT_CHANNELS } from "../contacts";

describe("studio contact channels (#648 «Связаться с нами»)", () => {
  it("lists the four channels in their display order, one per type", () => {
    const types = CONTACT_CHANNELS.map((channel) => channel.type);
    expect(types).toEqual(["max", "telegram", "phone", "email"]);
    expect(new Set(types).size).toBe(types.length);
  });

  it("gives every channel a link of its own kind", () => {
    for (const channel of CONTACT_CHANNELS) {
      const scheme =
        channel.type === "phone" ? "tel:" : channel.type === "email" ? "mailto:" : "https://";
      expect(channel.href.startsWith(scheme)).toBe(true);
    }
  });
});
