/**
 * The primary-button face shared across the auth surfaces (#593/#651):
 * Button.tsx `variant="primary" size="lg"` classes + `w-full` + the
 * focus-visible ring. Button.tsx itself is not refactored (it stays
 * generic); raw buttons and `tel:` links that need its exact look but not
 * the component (no className/testid passthrough there) import this
 * constant instead of hand-inlining a drifting copy.
 */
export const PRIMARY_BUTTON_CLASSES = [
  "rounded-lg font-medium transition w-full",
  "bg-[#004D56] text-white hover:bg-[#006670]",
  "px-6 py-3 text-lg",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#004D56]",
].join(" ");
