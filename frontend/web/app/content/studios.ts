import { locationKey } from "@/app/lib/location-link";

/**
 * Статичное содержание страниц студий (#731): тексты и списки фотографий
 * перенесены с прежнего сайта на Tilda 05.12.2026, серверных данных нет.
 *
 * Фотографии лежат на медиа-томе и отдаются по адресу
 * /images/public/locations/<slug>/NN.jpg — тот же способ, что фон главной
 * (#685): на проде файлы на томе, в репозитории — такое же зеркало для
 * стенда и e2e. Первое фото списка — обложка страницы и карточки студии.
 */

export interface Studio {
  /** Адрес страницы /locations/<slug>; совпадает с ключом студии в базе
   * (короткое название), поэтому ссылка в селекторе строится по ключу. */
  slug: string;
  /** Заголовок страницы. */
  title: string;
  /** Название в списке студий — как в блоке «Арт-студии» прежней главной. */
  shortName: string;
  resort: string;
  /** Адрес одной строкой для списка студий — оттуда же. */
  cardAddress: string;
  tags: string;
  /** Условие посещения; на прежнем сайте набрано жирным. */
  note?: string;
  paragraphs: readonly string[];
  /** Последняя строка — ссылка на карту (как на прежнем сайте). */
  address: readonly string[];
  mapUrl: string;
  galleryTitle: string;
  photos: readonly string[];
}

const photo = (slug: string, n: number) =>
  `/images/public/locations/${slug}/${String(n).padStart(2, "0")}.jpg`;

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const photos = (slug: string, cover: number | undefined, all: readonly number[]) => {
  const rest = all.filter((n) => n !== cover);
  return (cover === undefined ? rest : [cover, ...rest]).map((n) => photo(slug, n));
};

export const STUDIOS: readonly Studio[] = [
  {
    slug: "alpika",
    title: "Арт-студия на Альпике",
    shortName: "Альпика",
    resort: "Газпром Поляна",
    cardAddress: "нижняя станция канатных дорог, 2 этаж",
    tags: "живопись | керамика",
    paragraphs: [
      "Наша новенькая студия в здании нижней станции канатной дороги Альпика, на 2 этаже, рядом с инфоцентром.",
      "С комфортом разместится до 10 человек. Из студии открывается завораживающий вид в сторону горы Ачишхо.",
      "Автомобильная парковка на -1 этаже (платная)",
      "С мая по октябрь проводим пленэры на Альпике на уровне 550 м. и 2256 м.",
    ],
    address: [
      "Нижняя станция канатной дороги \"Альпика\", 2 этаж, рядом с инфорцентром",
      "с.Эстосадок, ул. Олимпийская, 24",
    ],
    mapUrl: "https://yandex.ru/maps/-/CPQWn284",
    galleryTitle: "Фотографии с Альпики",
    photos: photos("alpika", 1, range(1, 12)),
  },
  {
    slug: "grand",
    title: "Арт-студия в Гранд Отель Поляна",
    shortName: "Гранд Отель Поляна",
    resort: "Газпром Поляна",
    cardAddress: "корпус C, 2 этаж, комн. 3227",
    tags: "живопись | керамика",
    note: "только для проживающих в отеле",
    paragraphs: [
      "Арт-студия Цветные Горы расположена в корпусе С, Гранд Отель Поляна, на 2 этаже. Рядом со студией стоит мольберт с нашим расписанием - мимо не пройдёте.",
    ],
    address: [
      "курорт Газпром Поляна, \"Гранд Отель Поляна\", корпус C, 2 этаж, комн. 3227",
      "с.Эстосадок, ул.Ачипсинская 26",
    ],
    mapUrl: "https://yandex.ru/maps/-/CPQWrW4d",
    galleryTitle: "Фотографии из Гранд Отель Поляна",
    photos: photos("grand", 2, range(1, 15)),
  },
  {
    slug: "1389",
    title: "Арт-студия в отеле Поляна 1389",
    shortName: "Поляна 1389 Отель и Спа",
    resort: "Газпром Поляна",
    cardAddress: "блок А, 2 этаж, комната 1237",
    tags: "живопись | керамика",
    note: "только для проживающих в отеле",
    paragraphs: [
      "Мы рады пригласить Вас в самую высокогорную студию рисования, расположенную в гостиничном комплексе \"Поляна 1389 Отель и Спа\".",
      "Потрясающие горные пейзажи вдохновляют на творчество, а талантливые мастера помогут Вам создать собственный шедевр. Выбирайте материал – масло, акрил, акварель или глина и записывайтесь на групповые или индивидуальные занятия.",
      "В летнее время проводим пленэры на террасе студии с вдохновляющим видом местных вершин.",
    ],
    address: [
      "курорт Газпром Поляна, Поляна 1389 Отель и Спа, корпус А, 2 этаж, комн.1237",
      "(рядом с лыжным хранилищем)",
      "с.Эстосадок, ул.Ачипсинская 8/11",
    ],
    mapUrl: "https://yandex.ru/maps/-/CPQWzQzg",
    galleryTitle: "Фотографии из Поляна 1389",
    photos: photos("1389", 6, range(1, 31)),
  },
];

export function studioBySlug(slug: string): Studio | undefined {
  return STUDIOS.find((studio) => studio.slug === slug);
}

export function studioPageHref(slug: string): string {
  return `/locations/${slug}`;
}

/** Страница студии по ключу из базы (короткому названию). Нет ключа или нет
 * страницы с таким адресом — undefined: у студии из базы может не быть
 * статичной страницы, ссылка в селекторе показывается только тем, у кого она есть. */
export function studioPageHrefByKey(
  shortTitle: string | null | undefined,
): string | undefined {
  const key = locationKey(shortTitle);
  return key !== undefined && studioBySlug(key) ? studioPageHref(key) : undefined;
}

/** Расписание на главной с выбранной студией (#708). */
export function studioScheduleHref(slug: string): string {
  return `/?locations=${slug}`;
}
