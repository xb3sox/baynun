import { expect, test } from "@playwright/test";

import { SITE, stubSiteAndApi } from "../helpers/widget-stub";

/**
 * The widget's colours (issue #1053), on the built widget.js against a
 * stubbed API: they follow the owner's choice, not the visitor's device.
 */
const LIGHT = "rgb(247, 245, 240)";
const DARK = "rgb(20, 20, 22)";

for (const { name, device, theme, background } of [
  { name: "unset is light", device: "dark", background: LIGHT },
  { name: "light is light", device: "dark", theme: "light", background: LIGHT },
  { name: "dark is dark", device: "light", theme: "dark", background: DARK },
  { name: "auto follows it", device: "dark", theme: "auto", background: DARK },
  {
    name: "auto follows it",
    device: "light",
    theme: "auto",
    background: LIGHT,
  },
] as const) {
  test(`on a ${device} device, ${name}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: device });
    await stubSiteAndApi(page, { preChat: false, branding: { theme } });
    await page.goto(SITE);
    await page.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByRole("dialog")).toHaveCSS(
      "background-color",
      background,
    );
  });
}
