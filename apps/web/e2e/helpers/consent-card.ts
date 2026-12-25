import { expect, type Locator, type Page } from "@playwright/test";

/** The first-visit consent card. */
export const consentCard = (page: Page) =>
  page.getByTestId("consent-banner-card");

/** True when any part of the two boxes shares a pixel. */
export const overlaps = async (a: Locator, b: Locator) => {
  const [boxA, boxB] = await Promise.all([a.boundingBox(), b.boundingBox()]);
  if (!boxA || !boxB) throw new Error("element is not laid out");
  return (
    boxA.x < boxB.x + boxB.width &&
    boxB.x < boxA.x + boxA.width &&
    boxA.y < boxB.y + boxB.height &&
    boxB.y < boxA.y + boxA.height
  );
};

/**
 * Tabs through the page with the card still open and returns every control
 * that was entirely behind it while focused (WCAG 2.4.11, focus not
 * obscured), plus how many controls took focus.
 */
export const walkBehindCard = async (page: Page, maxTabs = 150) => {
  await expect(consentCard(page)).toBeVisible();
  const hidden: string[] = [];
  let stops = 0;
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(async () => {
      const card = document.querySelector(
        '[data-testid="consent-banner-card"]',
      );
      const active = document.activeElement;
      if (!card || !active || active === document.body) return "end";
      if (card.contains(active)) return "card";
      const seen = active.hasAttribute("data-walked");
      active.setAttribute("data-walked", "");
      if (seen) return "end";
      // The page scrolls smoothly to the control: measure where it comes to
      // rest, once it has not moved for 10 frames.
      let top = Number.NaN;
      for (let still = 0; still < 10;) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const next = active.getBoundingClientRect().top;
        still = next === top ? still + 1 : 0;
        top = next;
      }
      const box = active.getBoundingClientRect();
      const cover = card.getBoundingClientRect();
      const isHidden =
        box.left >= cover.left &&
        box.right <= cover.right &&
        box.top >= cover.top &&
        box.bottom <= cover.bottom;
      const name =
        active.getAttribute("aria-label") ?? active.textContent?.trim() ?? "";
      return { isHidden, name: `${active.tagName} ${name.slice(0, 60)}` };
    });
    if (stop === "end") break;
    if (stop === "card") continue;
    stops++;
    if (stop.isHidden) hidden.push(stop.name);
  }
  return { hidden, stops };
};
