import { describe, it, expect } from "vitest";
import { TEAM } from "../about";
import { CORPORATE_PHOTOS } from "../corporate";
import { SERVICE_GROUPS } from "../services";
import {
  STUDIOS,
  studioBySlug,
  studioPageHrefByKey,
  studioScheduleHref,
} from "../studios";

// ── Sanity of the static content moved from the former site (#731): the
// selectors and the pages rely on these invariants.

describe("Studio pages directory (#731)", () => {
  it("resolves a database key (short title) to the page address", () => {
    expect(studioPageHrefByKey("grand")).toBe("/locations/grand");
    // The same key rule as the server: trimmed, case-insensitive.
    expect(studioPageHrefByKey(" 1389 ")).toBe("/locations/1389");
    expect(studioPageHrefByKey("Alpika")).toBe("/locations/alpika");
  });

  it("gives no link to a studio without a page or without a key", () => {
    expect(studioPageHrefByKey("rosa")).toBeUndefined();
    expect(studioPageHrefByKey("")).toBeUndefined();
    expect(studioPageHrefByKey(null)).toBeUndefined();
    expect(studioPageHrefByKey(undefined)).toBeUndefined();
  });

  it("keeps slugs unique and in the key format the server allows", () => {
    const slugs = STUDIOS.map((studio) => studio.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    slugs.forEach((slug) => {
      expect(slug).toMatch(/^[a-z0-9-]{1,50}$/);
      expect(studioBySlug(slug)).toBeDefined();
    });
  });

  it("builds the schedule link that selects the studio on the home page", () => {
    expect(studioScheduleHref("grand")).toBe("/?locations=grand");
  });

  it("keeps every studio photo inside the studio's own folder, cover first", () => {
    STUDIOS.forEach((studio) => {
      expect(studio.photos.length).toBeGreaterThanOrEqual(2);
      expect(new Set(studio.photos).size).toBe(studio.photos.length);
      studio.photos.forEach((src) => {
        expect(src).toMatch(new RegExp(`^/images/public/locations/${studio.slug}/\\d{2}\\.jpg$`));
      });
    });
  });
});

describe("Services, team and corporate content (#731)", () => {
  it("holds 8 master classes in 3 groups with unique titles and anchors", () => {
    const items = SERVICE_GROUPS.flatMap((group) => group.items);
    expect(items).toHaveLength(8);
    expect(new Set(items.map((item) => item.title)).size).toBe(items.length);
    expect(new Set(SERVICE_GROUPS.map((group) => group.id)).size).toBe(SERVICE_GROUPS.length);
    items.forEach((item) => {
      expect(item.prices.length).toBeGreaterThan(0);
    });
  });

  it("holds a photo per team member and per corporate tile", () => {
    expect(TEAM).toHaveLength(10);
    TEAM.forEach((member) => expect(member.photo).toMatch(/^\/images\/public\/about\/\d{2}\.jpg$/));
    expect(CORPORATE_PHOTOS).toHaveLength(4);
  });
});
