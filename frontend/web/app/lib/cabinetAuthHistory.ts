/**
 * The browser-history marker of the cabinet auth step (#651): a successful
 * phone submit pushes a marker entry, so the browser Back returns from the
 * auth screen to the phone form (instead of bouncing off /cabinet/records)
 * and «Вперёд» onto a stale marker never re-triggers the call — the entry is
 * extinguished in place. Pure window.history wiring, no React.
 */

/** R1: leaves a marker entry on the session history — the entry the browser
 * Back will consume to get from the auth screen back to the phone form. */
export function pushCabinetAuthMarker(): void {
  window.history.pushState({ memoCabinetAuthStep: true }, "");
}

/** True when a history entry's state is the cabinet auth marker. */
export function isCabinetAuthMarker(state: unknown): boolean {
  if (typeof state !== "object" || state === null) return false;
  return (state as { memoCabinetAuthStep?: unknown }).memoCabinetAuthStep === true;
}

/** R5: removes a stale marker from the CURRENT entry (e.g. after F5 on the
 * auth screen the marker survived the reload but no live auth step did). */
export function extinguishCabinetAuthMarker(): void {
  if (isCabinetAuthMarker(window.history.state)) {
    window.history.replaceState(null, "");
  }
}
