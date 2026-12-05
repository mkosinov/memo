import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LOCATION_LINK_SCROLL_SCRIPT } from '../location-link-scroll';

// GH #708, раздел 3: скрипт прокручивает страницу к блоку расписания, когда
// адрес содержит непустой параметр `locations`. jsdom 29 не реализует оба
// задействованных API: у HTMLElement нет scrollIntoView, у History нет
// свойства scrollRestoration. Тест предоставляет их сам: mock записывает
// вызовы, собственное свойство со значением 'auto' доказывает, что скрипт
// действительно присвоил 'manual', — ни одно утверждение не ослаблено.

const scrollIntoViewMock = vi.fn();

function runScript(): void {
  new Function(LOCATION_LINK_SCROLL_SCRIPT)();
}

let schedule: HTMLElement;

beforeEach(() => {
  scrollIntoViewMock.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrollIntoViewMock,
  });
  Object.defineProperty(window.history, 'scrollRestoration', {
    configurable: true,
    writable: true,
    value: 'auto',
  });
  schedule = document.createElement('section');
  schedule.id = 'schedule';
  document.body.appendChild(schedule);
});

afterEach(() => {
  schedule.remove();
  window.history.replaceState({}, '', '/');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  Reflect.deleteProperty(window.history, 'scrollRestoration');
});

describe('LOCATION_LINK_SCROLL_SCRIPT', () => {
  it('?locations=grand → scrollIntoView on #schedule, scrollRestoration = manual', () => {
    window.history.pushState({}, '', '/?locations=grand');

    runScript();

    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewMock.mock.instances[0]).toBe(schedule);
    expect(window.history.scrollRestoration).toBe('manual');
  });

  it('no locations parameter → no scroll, scrollRestoration untouched', () => {
    window.history.pushState({}, '', '/');

    runScript();

    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(window.history.scrollRestoration).toBe('auto');
  });

  it('?locations= (empty value) → no scroll', () => {
    window.history.pushState({}, '', '/?locations=');

    runScript();

    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(window.history.scrollRestoration).toBe('auto');
  });

  it('?locations=&locations=grand → scroll (at least one non-empty value)', () => {
    window.history.pushState({}, '', '/?locations=&locations=grand');

    runScript();

    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewMock.mock.instances[0]).toBe(schedule);
  });
});
