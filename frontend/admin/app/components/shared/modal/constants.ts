// Standard modal cap for all admin modals. The shell sizes to its CONTENT
// up to max-h (GH #262): a short form (PasswordModal) is no longer stretched
// to a fixed height, while tall content (MyDataModal) is capped and its
// overflow-y-auto body scrolls.
// GH #598: a consumer may OPT INTO a fixed height via the `heightClass` prop
// (e.g. the activity modal passes h-[85dvh]); the cap stays — it supplements,
// never replaces.
export const MODAL_CONTAINER_CLASS = 'flex flex-col overflow-hidden max-h-[85vh]';
export const MODAL_MAX_WIDTH = 'max-w-2xl md:max-w-[800px]';

// Small variant (compact forms: single field, no scrollable lists)
export const MODAL_SMALL_CLASS = 'flex flex-col overflow-hidden max-h-[60vh]';
export const MODAL_SMALL_MAX_WIDTH = 'max-w-lg';

// #808: opt-in mobile fullscreen stage (spec «Записи (/records)»). Below
// Tailwind md the dialog becomes a fullscreen surface: full height via the
// same dvh mechanics `heightClass` uses (max-md:h-[100dvh], responsive
// variants sort after base utilities so it also overrides a caller-pinned
// h-[Ndvh] below md), the base cap lifted, max-w/margins/rounding removed,
// safe-area paddings (env() with 0px fallbacks — pairs with viewportFit:
// 'cover'). At/above md none of these apply: the desktop modal is unchanged.
export const MODAL_MOBILE_FULLSCREEN_CLASS =
  'max-md:h-[100dvh] max-md:max-h-none max-md:max-w-none max-md:mx-0 max-md:rounded-none ' +
  'max-md:pt-[env(safe-area-inset-top,0px)] max-md:pb-[env(safe-area-inset-bottom,0px)] ' +
  'max-md:pl-[env(safe-area-inset-left,0px)] max-md:pr-[env(safe-area-inset-right,0px)]';
