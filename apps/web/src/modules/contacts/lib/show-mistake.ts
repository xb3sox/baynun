/**
 * Puts the cursor in a field that needs another look, and brings its label and
 * its message into view with it.
 */
export function showMistake(inputId: string) {
  const input = document.getElementById(inputId);
  input?.focus({ preventScroll: true });
  input?.closest("[data-slot=field]")?.scrollIntoView({ block: "nearest" });
}
