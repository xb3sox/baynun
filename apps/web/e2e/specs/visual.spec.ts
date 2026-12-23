import { expect, test } from "@playwright/test";

import {
  chromeOnly,
  expectScreen,
  VISUAL_LOCALES,
  VISUAL_THEMES,
  VISUAL_VIEWPORTS,
} from "../helpers/visual";
import { publicRoutes } from "../routes";

// Visual regression (#357): the signed-out key screens against their
// baselines. Update a baseline only in an owner-approved PR.

// A pixel diff is deterministic and toHaveScreenshot already waits for a
// stable frame: retrying only triples the run and can push the job past its
// timeout before the *-actual.png artifact is uploaded.
test.describe.configure({ retries: 0 });

// Chrome sometimes froze here while recording video (#1018). A failure still
// saves the expected, actual and diff images.
test.use({ video: "off" });

const KEY_SCREENS = new Set(["home", "pricing", "login"]);
// Wait for the server-rendered legal details below the navigation.
const MARKETING_READY = "footer dl";
const screens = publicRoutes
  .filter((route) => KEY_SCREENS.has(route.name))
  .map((route) =>
    route.name === "login" ? route : { ...route, ready: MARKETING_READY },
  );

for (const locale of VISUAL_LOCALES) {
  for (const theme of VISUAL_THEMES) {
    for (const viewport of VISUAL_VIEWPORTS) {
      test.describe(`visual ${locale} ${theme} ${viewport.name}px`, () => {
        test.use({
          viewport: { width: viewport.width, height: viewport.height },
        });

        test("key public screens match their baselines", async ({
          page,
        }, testInfo) => {
          test.skip(!chromeOnly(testInfo), "Chrome baselines only");
          // A renamed route must fail here, not silently drop its screen.
          expect(screens.map((route) => route.name).sort()).toEqual(
            [...KEY_SCREENS].sort(),
          );
          test.setTimeout(screens.length * 20_000);
          for (const route of screens) {
            await test.step(route.name, () =>
              expectScreen(page, {
                locale,
                theme,
                viewport: viewport.name,
                route,
              }),
            );
          }
        });
      });
    }
  }
}
