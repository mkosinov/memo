import { expect, test, type Page } from "playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

const offer = {
  id: "36abe1df-d20a-4f4a-9b05-efe13c546da2",
  kind: "certificate",
  currency: "RUB",
  price_rub: 2400,
  details: { nominal_rub: 2500, validity_days: 30 },
};

interface Checkout {
  request_id: string;
  items: Array<{
    offer_id: string;
    kind: string;
    expected_price_rub: number;
    details: {
      expected_nominal_rub: number;
      expected_validity_days: number;
      inscription: string;
    };
  }>;
}

function receipt(checkout: Checkout) {
  return {
    id: crypto.randomUUID(),
    currency: "RUB",
    total_rub: checkout.items.reduce((amount, item) => amount + item.expected_price_rub, 0),
    status: "pending_payment",
    created_at: "2026-12-29T12:00:00Z",
    items: checkout.items.map(item => ({
      id: crypto.randomUUID(),
      offer_id: item.offer_id,
      kind: item.kind,
      price_rub: item.expected_price_rub,
      details: {
        nominal_rub: item.details.expected_nominal_rub,
        validity_days: item.details.expected_validity_days,
        inscription: item.details.inscription,
      },
    })),
  };
}

async function openCertificates(page: Page) {
  await page.goto("/shop");
  await expect(page.getByRole("heading", { name: "Магазин" })).toBeVisible();
  await page.getByRole("link", { name: "Сертификаты" }).click();
}

test("shop-certificate-offers", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/v1/public/shop/offers", route => {
    if (route.request().method() !== "GET") return route.continue();
    calls += 1;
    return calls === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: [offer] });
  });
  await openCertificates(page);
  await expect(page.getByText("Не удалось загрузить предложения.")).toBeVisible();
  await page.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(page).toHaveURL(/\/shop\?category=certificates$/);
  await expect(page.getByText(/Номинал 2\s500/)).toBeVisible();
  await expect(page.getByText(/Цена 2\s400/)).toBeVisible();
  await expect(page.getByText(/Срок действия — 30/)).toBeVisible();
});

test("shop-certificate-order", async ({ page }) => {
  await page.route("**/api/v1/public/shop/offers", route => route.request().method() === "GET"
    ? route.fulfill({ json: [offer] }) : route.continue());
  const requests: Checkout[] = [];
  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/public/shop/orders", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Checkout;
    requests.push(body);
    if (requests.length === 1) {
      await wait;
      await route.fulfill({ status: 429 });
    } else if (requests.length === 2) {
      await route.fulfill({ status: 503 });
    } else {
      await route.fulfill({ status: 201, json: receipt(body) });
    }
  });

  await openCertificates(page);
  const add = page.getByRole("button", { name: "Добавить в корзину" });
  await add.click();
  await add.click();
  const labels = page.getByRole("textbox", { name: "Надпись" });
  await labels.nth(0).fill("Первая надпись");
  await labels.nth(1).fill("<Вторая надпись>");
  await expect(page.getByText(/Итого 4\s800/)).toBeVisible();
  const submit = page.getByRole("button", { name: "Оформить заказ" });
  await submit.click();
  await expect(submit).toBeDisabled();
  release();
  await expect(page.getByText("Не удалось оформить заказ. Попробуйте ещё раз.")).toBeVisible();
  await expect(labels.nth(0)).toHaveValue("Первая надпись");
  await submit.click();
  await expect(page.getByText("Не удалось оформить заказ. Попробуйте ещё раз.")).toBeVisible();
  await submit.click();
  await expect(page.getByRole("heading", { name: "Заказ создан" })).toBeVisible();
  await expect(page.getByText(/Ожидает оплаты · 4\s800/)).toBeVisible();
  expect(requests).toEqual([requests[0], requests[0], requests[0]]);
  expect(requests[0].items.map(item => item.details.inscription)).toEqual([
    "Первая надпись", "<Вторая надпись>",
  ]);
});

test("shop-offer-changed", async ({ page }) => {
  const other = { ...offer, id: "3ebc9802-cb95-4632-9481-31eec30d9db9", price_rub: 1800 };
  const requests: Checkout[] = [];
  await page.route("**/api/v1/public/shop/offers", route => route.request().method() === "GET"
    ? route.fulfill({ json: [offer, requests.length ? { ...other, price_rub: 1900 } : other] })
    : route.continue());
  await page.route("**/api/v1/public/shop/orders", route => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as Checkout;
    requests.push(body);
    return requests.length === 1
      ? route.fulfill({
        status: 409,
        json: { detail: { code: "offer_changed", message: "offer_changed", item_index: 1 } },
      })
      : route.fulfill({ status: 201, json: receipt(body) });
  });
  await openCertificates(page);
  const add = page.getByRole("button", { name: "Добавить в корзину" });
  await add.nth(0).click();
  await add.nth(1).click();
  const labels = page.getByRole("textbox", { name: "Надпись" });
  await labels.nth(0).fill("Первый подарок");
  await labels.nth(1).fill("Второй подарок");
  const submit = page.getByRole("button", { name: "Оформить заказ" });
  await submit.click();
  await expect(page.getByText(/Условия изменились/)).toBeVisible();
  await expect(page.getByText(/Итого 4\s300/)).toBeVisible();
  await expect(labels.nth(0)).toHaveValue("Первый подарок");
  await expect(labels.nth(1)).toHaveValue("Второй подарок");
  await submit.click();
  await expect(page.getByRole("heading", { name: "Заказ создан" })).toBeVisible();
  expect(requests[1].request_id).not.toBe(requests[0].request_id);
  expect(requests[1].items.map(item => item.expected_price_rub)).toEqual([2400, 1900]);
});

test("shop-empty-catalog", async ({ page }) => {
  await page.route("**/api/v1/public/shop/offers", route => route.request().method() === "GET"
    ? route.fulfill({ json: [] }) : route.continue());
  await openCertificates(page);
  await expect(page.getByRole("heading", { name: "Магазин" })).toBeVisible();
  await expect(page.getByText("Сейчас нет доступных сертификатов")).toBeVisible();
});

for (const scenario of [
  { name: "shop-modulbank-start", status: "available", expected: "" },
  { name: "shop-modulbank-paid", status: "paid", expected: "Заказ оплачен" },
  { name: "shop-modulbank-pending", status: "checking", expected: "Проверяем оплату" },
  { name: "shop-modulbank-retry", status: "failed", expected: "Оплата не прошла" },
] as const) {
  test(scenario.name, async ({ page }) => {
    const orderId = crypto.randomUUID();
    let key = "";
    let sent = 0;
    const bank = "https://pay.modulbank.ru/bill-test";
    await page.route("**/api/v1/public/shop/offers", route => route.fulfill({ json: [offer] }));
    await page.route("**/api/v1/public/shop/orders", route => {
      const checkout = route.request().postDataJSON() as Checkout;
      key = checkout.request_id;
      return route.fulfill({
        status: 201,
        json: { ...receipt(checkout), id: orderId, total_rub: 2399.50, total_kopecks: 239950 },
      });
    });
    await page.route(`**/shop/orders/${orderId}/payment-status`, route => {
      expect(route.request().postDataJSON()).toEqual({ key });
      return route.fulfill({ json: {
        order_id: orderId,
        status: scenario.status,
        ...(scenario.status === "failed" ? { payment_url: bank } : {}),
      } });
    });
    await page.route(`**/shop/orders/${orderId}/pay`, route => {
      expect(route.request().postDataJSON()).toEqual({ key });
      sent += 1;
      return route.fulfill({ json: { order_id: orderId, status: "pending", payment_url: bank } });
    });
    await page.route(bank, route => route.fulfill({ body: "Платёжная страница" }));
    await openCertificates(page);
    await expect(page.getByText(/Цена 2\s400\s₽/)).toBeVisible();
    await page.getByRole("button", { name: "Добавить в корзину" }).click();
    await page.getByRole("button", { name: "Оформить заказ" }).click();

    if (scenario.status === "available" || scenario.status === "failed") {
      if (scenario.expected) await expect(page.getByText(scenario.expected, { exact: false })).toBeVisible();
      await expect(page.getByText(/2\s399,50\s₽/)).toBeVisible();
      await page.getByRole("button", { name: "Оплатить заказ" }).click();
      await expect(page).toHaveURL(bank);
      expect(sent).toBe(1);
    } else {
      await expect(page.getByRole("heading", { name: "Заказ создан" })).toBeVisible();
      await page.goto(`/shop?order=${orderId}`);
      await expect(page.getByText(scenario.expected)).toBeVisible();
      expect(sent).toBe(0);
    }
  });
}
