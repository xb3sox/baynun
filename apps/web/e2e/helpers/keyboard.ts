import { expect, type Locator, type Page } from "@playwright/test";

/** More stops than any core task needs from the top of its page. */
const MAX_TABS = 80;

/** Puts focus before the first control, as on a freshly opened page. */
const focusPageStart = (page: Page) =>
  page.evaluate(() => {
    // blur() would keep Chrome's starting point where focus was.
    const anchor = document.createElement("span");
    anchor.tabIndex = -1;
    document.body.prepend(anchor);
    anchor.focus({ preventScroll: true });
  });

/**
 * Tabs from where focus is until `target` holds it, so a control that Tab
 * cannot reach fails the test. No click, no `focus()`.
 */
export const tabTo = async (
  page: Page,
  target: Locator,
  { fromStart = false }: { fromStart?: boolean } = {},
) => {
  await expect(target).toBeVisible();
  if (fromStart) await focusPageStart(page);
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press("Tab");
    // `:focus` also matches inside a shadow root (the widget).
    if (await target.evaluate((element) => element.matches(":focus"))) return;
  }
  throw new Error(
    `Tab never reached ${target.toString()} in ${MAX_TABS} presses`,
  );
};
