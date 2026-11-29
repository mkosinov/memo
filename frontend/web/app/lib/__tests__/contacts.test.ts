import { describe, it, expect } from "vitest";
import {
  CONTACT_PHONE_PRETTY,
  CONTACT_PHONE_TEL,
  CONTACT_MAX_URL,
  CONTACT_TELEGRAM_URL,
} from "../contacts";

describe("contact constants (#651 «Связаться с нами», hardcoded until #648)", () => {
  it("pins the four constants letter by letter", () => {
    expect(CONTACT_PHONE_PRETTY).toBe("+7 999 630 09 00");
    expect(CONTACT_PHONE_TEL).toBe("tel:+79996300900");
    expect(CONTACT_MAX_URL).toBe(
      "https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4",
    );
    expect(CONTACT_TELEGRAM_URL).toBe("https://t.me/colourmountains");
  });
});
