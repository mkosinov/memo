'use client';

/**
 * @memo/phone/components — components entry.
 *
 * The unified phone field component (GH #649 Task 2): the composite field
 * `[«+7 ⌄»] │ [remainder] [×]` with the country selector, the unified error
 * line, the international «+» input/paste parse and strict completeness —
 * the one field rendered by web and admin alike.
 *
 * Every component source file carries its own 'use client' directive (the
 * apps resolve the package from SOURCE via tsconfig paths / vitest aliases,
 * so each module must mark the client boundary itself); the dist banner +
 * dist directive test arrive in Task 2.3.
 */

export {
  PhoneField,
  phoneVisible,
  phoneCompact,
  phoneIsComplete,
  phoneErrorText,
  PHONE_EMPTY_ERROR,
} from './components/PhoneField';
export type { PhoneFieldProps, PhoneFieldValue } from './components/PhoneField';

export { PhoneCountrySelect } from './components/CountrySelect';
export type { PhoneCountrySelectProps } from './components/CountrySelect';
