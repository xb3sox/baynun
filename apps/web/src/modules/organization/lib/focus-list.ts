/** About half a second, so a window has the time to close first. */
const FRAMES = 30;

/**
 * A row that goes away takes the focus with it. The list, which is the panel
 * of the open tab, gets it then, so Tab does not start at the top of the page.
 */
export function focusList(frames = FRAMES) {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      document
        .querySelector<HTMLElement>('[role="tabpanel"]')
        ?.focus({ preventScroll: true });
    } else if (frames > 1) {
      focusList(frames - 1);
    }
  });
}
