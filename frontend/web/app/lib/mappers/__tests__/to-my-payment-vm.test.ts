import { describe, it, expect } from "vitest";
import { toMyPaymentRowView } from "../to-my-payment-vm";
import { myPaymentItem } from "@/app/__tests__/fixtures/cabinet";

describe("toMyPaymentRowView (GET /my/client/payments item → «Мои платежи» row view)", () => {
  it("maps all row fields: formatted amount, method label, payment date, lesson context", () => {
    const vm = toMyPaymentRowView(
      myPaymentItem({
        amount: 6000,
        method: "card",
        created_at: "2026-06-16T12:00:00",
        record: {
          id: "rec-1",
          activity_date: "2026-06-15",
          service_title: "Морской пейзаж",
        },
      }),
    );

    expect(vm).toEqual({
      id: "pay-1",
      amountFormatted: "6 000 ₽",
      methodLabel: "Карта",
      cashboxId: null,
      cashboxName: null,
      dateFormatted: "16 июня",
      serviceTitle: "Морской пейзаж",
      lessonDateFormatted: "15 июня",
    });
  });

  it.each(["2026-12-05T22:00:00", "2026-12-05T22:00:00Z", "2026-12-06T01:00:00+03:00"])(
    "displays the studio's date for a UTC payment near midnight (%s)",
    (created_at) => {
      expect(toMyPaymentRowView(myPaymentItem({ created_at })).dateFormatted).toBe("6 декабря");
    },
  );

  it("translates every payment method to its exact Russian label", () => {
    const cases = [
      ["cash", "Наличные"],
      ["card", "Карта"],
      ["transfer", "Перевод"],
    ] as const;
    for (const [method, label] of cases) {
      expect(toMyPaymentRowView(myPaymentItem({ method })).methodLabel).toBe(label);
    }
  });

  it("labels a null method (legal by model) as «Способ не указан»", () => {
    expect(toMyPaymentRowView(myPaymentItem({ method: null })).methodLabel).toBe(
      "Способ не указан",
    );
  });

  // ─── #850, spec US-6: the cashbox name drives the label ────────────────────

  it("shows a custom cashbox name instead of the method label", () => {
    const vm = toMyPaymentRowView(
      myPaymentItem({
        cashbox_id: "cb-1",
        cashbox_name: "Касса на Ленинском",
        method: "cash",
      }),
    );

    expect(vm.methodLabel).toBe("Касса на Ленинском");
    expect(vm.cashboxId).toBe("cb-1");
    expect(vm.cashboxName).toBe("Касса на Ленинском");
  });

  it("shows a built-in cashbox by its NAME («Карта»), not the method code", () => {
    expect(
      toMyPaymentRowView(
        myPaymentItem({
          cashbox_id: "built-in-card",
          cashbox_name: "Карта",
          method: "card",
        }),
      ).methodLabel,
    ).toBe("Карта");
    expect(
      toMyPaymentRowView(
        myPaymentItem({
          cashbox_id: "built-in-cash",
          cashbox_name: "Наличные",
          method: "cash",
        }),
      ).methodLabel,
    ).toBe("Наличные");
  });

  it("falls back to the legacy method label when the cashbox pair is null", () => {
    expect(
      toMyPaymentRowView(
        myPaymentItem({ cashbox_id: null, cashbox_name: null, method: "transfer" }),
      ).methodLabel,
    ).toBe("Перевод");
  });

  it("shows «Способ не указан» only when BOTH cashbox and method are absent", () => {
    expect(
      toMyPaymentRowView(
        myPaymentItem({ cashbox_id: null, cashbox_name: null, method: null }),
      ).methodLabel,
    ).toBe("Способ не указан");
  });

  it("formats the amount with the ru-RU thousands separator", () => {
    expect(
      toMyPaymentRowView(myPaymentItem({ amount: 2000 })).amountFormatted,
    ).toBe("2 000 ₽");
  });
});
