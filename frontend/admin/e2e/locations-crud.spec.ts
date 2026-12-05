import { test, expect } from './fixtures/test';
import type { Locator } from '@playwright/test';
import { waitForLocationsReady } from './fixtures/helpers';
import { cleanup, createTestLocation } from './fixtures/factories';

/**
 * E2E tests for Locations page: table rendering, CRUD operations,
 * modal behavior, and filters.
 *
 * Requires: dev server on :3001, backend on :8000
 */

// ---------------------------------------------------------------------------
// Tests — Locations Page
// ---------------------------------------------------------------------------

test.describe('Locations — Table and Navigation', () => {
  test('navigates to locations page and renders table', async ({ page }) => {
    await waitForLocationsReady(page);
    await expect(page.getByText('Управление локациями')).toBeVisible();
    await expect(page.getByText('+ Добавить локацию')).toBeVisible();
    await expect(page.locator('table')).toBeVisible();
  });

  test('search filter works', async ({ page }) => {
    await waitForLocationsReady(page);
    const searchInput = page.getByPlaceholder('Название или адрес...');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('тест');
  });

  test('status filter works', async ({ page }) => {
    await waitForLocationsReady(page);
    const statusSelect = page.getByLabel('Фильтр по статусу');
    await expect(statusSelect).toBeVisible();
    await statusSelect.selectOption('archived');
  });
});

test.describe('Locations — Create Modal', () => {
  test('opens create modal when clicking add button', async ({ page }) => {
    await waitForLocationsReady(page);
    await page.click('text=+ Добавить локацию');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Новая локация')).toBeVisible();
  });

  test('validates required fields in create modal', async ({ page }) => {
    await waitForLocationsReady(page);
    await page.click('text=+ Добавить локацию');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await dialog.getByText('Сохранить').click();
    await page.waitForTimeout(300);
    const errors = dialog.locator('[style*="danger"], .text-red-500');
    await expect(errors.first()).toBeVisible({ timeout: 5_000 });
  });
});

// ---------------------------------------------------------------------------
// GH #708 — сценарий 8: короткое название — ключ ссылки на студию (админка)
//
//   8.1  занятый ключ: POST → 409, всплывающее сообщение «Студия с таким
//        коротким названием уже есть» над ОТКРЫТОЙ формой (форма не
//        закрывается при отказе сервера, введённые значения остаются).
//   8.2  кириллица в ключе: «Только латинские буквы, цифры и дефис» под
//        полем, POST не отправлялся.
//   8.3  видимость включена (по умолчанию), ключ пуст: «Заполните короткое
//        название — по нему студия находится в ссылках на сайт» под полем,
//        POST не отправлялся.
//
// Контракт: сообщения формата/обязательности — текстом ПОД полем
// «Короткое название» (внутри блока поля); отказ сервера — всплывающим
// сообщением над открытой формой.
// ---------------------------------------------------------------------------

/**
 * Блок поля (родитель инпута) — текст ошибки рендерится в нём.
 * GREEN-run finding: `dialog.locator('div').filter({ has: dialog.getByLabel(...) })`
 * matches NOTHING — the `has` inner locator is evaluated starting from each
 * candidate div, and the `getByRole('dialog')` prefix finds no dialog inside
 * a field div. The input's own parent is the implementation-agnostic anchor.
 */
function fieldBlock(input: Locator): Locator {
  return input.locator('xpath=..');
}

/** Счётчик POST-запросов создания студии по pathname (без query/host). */
function countLocationPosts(page: import('@playwright/test').Page): () => number {
  let posts = 0;
  page.on('request', (r) => {
    if (
      new URL(r.url()).pathname.endsWith('/api/v1/locations') &&
      r.method() === 'POST'
    ) {
      posts++;
    }
  });
  return () => posts;
}

test.describe('GH #708 — сценарий 8: ключ короткого названия', () => {
  test('8.1 занятый ключ (другой регистр): 409, тост «Студия с таким коротким названием уже есть», форма остаётся открытой', async ({
    page,
    request,
  }) => {
    const owner = await createTestLocation(request, { short_title: 'taken' });
    try {
      await waitForLocationsReady(page);
      await page.getByText('+ Добавить локацию').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Новая локация')).toBeVisible();
      await dialog.getByLabel(/^Название\s*\*?$/).fill('Проверка занятого ключа');
      await dialog.getByLabel('Короткое название').fill('TAKEN'); // занят с точностью до регистра
      await dialog.getByLabel('Вместимость').fill('8');

      const post = page.waitForResponse(
        (r) =>
          r.url().includes('/api/v1/locations') &&
          r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await dialog.getByRole('button', { name: 'Сохранить' }).click();
      expect((await post).status()).toBe(409);

      // Всплывающее сообщение над открытой формой…
      await expect(page.getByTestId('toast-error')).toContainText(
        'Студия с таким коротким названием уже есть',
      );
      // …форма НЕ закрывается, введённые значения остаются.
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('Короткое название')).toHaveValue('TAKEN');
    } finally {
      await cleanup(request, `/api/v1/locations/${owner.id}`);
    }
  });

  test('8.2 кириллица в ключе — «Только латинские буквы, цифры и дефис» под полем, POST не отправлялся', async ({
    page,
  }) => {
    await waitForLocationsReady(page);
    await page.getByText('+ Добавить локацию').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Новая локация')).toBeVisible();
    await dialog.getByLabel(/^Название\s*\*?$/).fill('Гранд Отель');
    const short = dialog.getByLabel('Короткое название');
    await short.fill('Гранд'); // кириллица не проходит формат ключа
    await dialog.getByLabel('Вместимость').fill('8');
    const posts = countLocationPosts(page);

    await dialog.getByRole('button', { name: 'Сохранить' }).click();

    // Текст ПОД полем «Короткое название»…
    await expect(
      fieldBlock(short).getByText('Только латинские буквы, цифры и дефис'),
    ).toBeVisible();
    await expect(dialog).toBeVisible();
    // …и POST создания не отправлялся вовсе.
    expect(posts()).toBe(0);
  });

  test('8.3 видимость включена (по умолчанию), ключ пуст — сообщение под полем, POST не отправлялся', async ({
    page,
  }) => {
    await waitForLocationsReady(page);
    await page.getByText('+ Добавить локацию').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Новая локация')).toBeVisible();
    // Видимость включена по умолчанию (прямое связывание) — пустой ключ при ней недопустим.
    await expect(dialog.getByTestId('toggle-is-public')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await dialog.getByLabel(/^Название\s*\*?$/).fill('Без ключа');
    const short = dialog.getByLabel('Короткое название');
    await expect(short).toHaveValue('');
    await dialog.getByLabel('Вместимость').fill('8');
    const posts = countLocationPosts(page);

    await dialog.getByRole('button', { name: 'Сохранить' }).click();

    // Текст ПОД полем «Короткое название»…
    await expect(
      fieldBlock(short).getByText(
        'Заполните короткое название — по нему студия находится в ссылках на сайт',
      ),
    ).toBeVisible();
    await expect(dialog).toBeVisible();
    // …и POST создания не отправлялся вовсе.
    expect(posts()).toBe(0);
  });
});
