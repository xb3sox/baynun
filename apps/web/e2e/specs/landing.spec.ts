import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { pinTheme } from "../helpers/a11y";
import { watchPageHealth } from "../helpers/page-health";

import type { Page, Route } from "@playwright/test";

/** The section is in view and not hidden under the sticky header. */
const expectClearOfHeader = async (target: Page, id: string) => {
  const section = target.locator(`#${id}`);
  await expect(section).toBeInViewport();
  await expect
    .poll(async () => {
      const header = await target.locator("header").first().boundingBox();
      const box = await section.boundingBox();
      return !!header && !!box && box.y >= header.y + header.height - 1;
    })
    .toBe(true);
};

/** The heading is fully visible: below the sticky header, above the fold. */
const expectHeadingClearOfHeader = async (target: Page, id: string) => {
  await expect
    .poll(async () => {
      const header = await target.locator("header").first().boundingBox();
      const box = await target.locator(`#${id}`).boundingBox();
      const height = await target.evaluate(() => window.innerHeight);
      return (
        !!header &&
        !!box &&
        box.y >= header.y + header.height - 1 &&
        box.y + box.height <= height + 1
      );
    })
    .toBe(true);
};

/**
 * The section sits where landing puts it: its top at its scroll margin, just
 * under the sticky header (not merely somewhere in view).
 */
const expectLanded = async (target: Page, id: string) => {
  await expectClearOfHeader(target, id);
  await expect
    .poll(() =>
      target.locator(`#${id}`).evaluate((element) => {
        const margin = Number.parseFloat(
          getComputedStyle(element).scrollMarginTop,
        );
        return Math.abs(element.getBoundingClientRect().top - margin);
      }),
    )
    .toBeLessThanOrEqual(1);
};

const cases = [
  {
    locale: "ar",
    dir: "rtl",
    videoTitle: "من سياسة التوصيل إلى إجابة الوكيل",
    play: "شغّل الفيديو",
    pause: "أوقف الفيديو مؤقتًا",
    h1: "عملاؤك يسألون، وبَيْنُون يجيب بالعربية",
    cta: "أنشئ وكيلك",
    faq: "هل يعمل على واتساب؟",
    answer: "ليس بعد.",
    privacyFaq: "كيف تتعاملون مع بياناتي؟",
    privacyLink: "سياسة الخصوصية",
    tabs: ["التدريب", "الإجابة", "التحويل", "العملاء المحتملون"],
    lead: "عميل محتمل جديد",
    soon: "قريبًا",
  },
  {
    locale: "en",
    dir: "ltr",
    videoTitle: "From a delivery policy to an agent’s answer",
    play: "Play video",
    pause: "Pause video",
    h1: "Customers ask. Baynun answers in Arabic.",
    cta: "Create your agent",
    faq: "Does it work on WhatsApp?",
    answer: "Not yet.",
    privacyFaq: "How do you handle my data?",
    privacyLink: "privacy policy",
    tabs: ["Train", "Answer", "Hand off", "Leads"],
    lead: "New lead",
    soon: "Coming soon",
  },
] as const;

/** Control: whether this browser plays the clip on a page without our code. */
const canPlayBareVideo = async (page: Page, demo: string) => {
  const bare = await page.context().newPage();
  await bare.route("**/bare-video", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<video preload="none" muted playsinline><source src="${demo}.mp4" /><source src="${demo}.webm" /></video>`,
    }),
  );
  await bare.goto(new URL("/bare-video", page.url()).href, {
    waitUntil: "domcontentloaded",
  });
  const isPlaying = await bare.locator("video").evaluate(async (node) => {
    const video = node as HTMLVideoElement;
    void video.play().catch(() => {});
    const deadline = performance.now() + 5000;
    while (video.currentTime === 0 && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    return video.currentTime > 0;
  });
  await bare.close();
  return isPlaying;
};

// TEMPORARY probe (#967): removed before merge.
for (const mode of [
  "click",
  "enter",
  "click reduced",
  "click theme",
  "click control",
  "tab enter",
  "tab enter reduced",
  "tab enter theme",
  "tab enter control",
  "tab enter reduced theme control",
  "click reduced theme control",
  "tab enter reduced theme control scroll",
]) {
  test(`video probe ${mode}`, async ({ page, browserName }) => {
    test.skip(browserName !== "webkit", "WebKit only");
    const has = (word: string) => mode.split(" ").includes(word);
    if (has("theme")) await pinTheme(page, "light");
    if (has("reduced"))
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.goto(localized(pathsConfig.index, "en"));
    const video = page.locator("#product-demo");
    await expect(video).toHaveAttribute("poster", /demo/);
    if (has("control")) await canPlayBareVideo(page, "/media/product-demo");
    await video.evaluate((node) => {
      const log: string[] = [];
      Object.assign(window, { probeLog: log });
      const start = performance.now();
      for (const name of [
        "play",
        "playing",
        "pause",
        "waiting",
        "stalled",
        "suspend",
        "loadeddata",
        "canplay",
        "error",
        "emptied",
        "abort",
        "seeking",
        "ended",
      ])
        node.addEventListener(name, () =>
          log.push(`${name}@${Math.round(performance.now() - start)}`),
        );
    });
    const play = page.getByRole("button", { name: "Play video" });
    if (has("tab")) {
      await video.scrollIntoViewIfNeeded();
      await page.locator("[data-preset]").last().focus();
      await page.keyboard.press("Tab");
    } else if (has("enter")) await play.focus();
    if (has("click")) await play.click();
    else await page.keyboard.press("Enter");
    const sample = () =>
      video.evaluate((node) => {
        const v = node as HTMLVideoElement;
        const box = v.getBoundingClientRect();
        return {
          t: v.currentTime,
          paused: v.paused,
          ready: v.readyState,
          net: v.networkState,
          top: Math.round(box.top),
          bottom: Math.round(box.bottom),
          height: innerHeight,
          log: (window as unknown as { probeLog: string[] }).probeLog.join(" "),
        };
      });
    await page.waitForTimeout(4000);
    const first = await sample();
    if (has("scroll")) await video.scrollIntoViewIfNeeded();
    await page.waitForTimeout(3000);
    console.log(`PROBE ${mode} ${JSON.stringify([first, await sample()])}`);
  });
}

test("system theme changes reset the demo to the matching poster", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("theme", "system"));
  await page.goto(localized(pathsConfig.index, "en"));
  // After the load: Playwright's Firefox drops the emulation on navigation.
  await page.emulateMedia({ colorScheme: "dark" });
  const video = page.locator("#product-demo");
  await expect(video).toHaveAttribute(
    "poster",
    "/media/product-demo-dark.webp",
  );
  const play = page.getByRole("button", { name: "Play video", exact: true });
  await play.click();
  await expect(video).toHaveAttribute("src", /product-demo-dark\.(mp4|webm)$/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(video).toHaveAttribute("poster", "/media/product-demo.webp");
  await expect(video).toHaveJSProperty("paused", true);
  await expect(video).not.toHaveAttribute("src");
  await expect(play).toBeVisible();
});

for (const {
  locale,
  dir,
  videoTitle,
  play,
  pause,
  h1,
  cta,
  faq,
  answer,
  privacyFaq,
  privacyLink,
  tabs,
  lead,
  soon,
} of cases) {
  // Own test without the shared beforeEach: the watcher must see the first
  // document load of a fresh context.
  test(`signed out: /${locale} landing hydrates without errors or reloads`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.index, locale));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    await page.waitForLoadState("networkidle");
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  });

  test(`/${locale} reduced motion keeps the poster until keyboard playback`, async ({
    page,
    browserName,
  }) => {
    // Exercise both saved overrides against the opposite system preference.
    const theme = locale === "ar" ? "dark" : "light";
    const demo =
      theme === "dark" ? "/media/product-demo-dark" : "/media/product-demo";
    await pinTheme(page, theme);
    await page.emulateMedia({
      reducedMotion: "reduce",
      colorScheme: theme === "dark" ? "light" : "dark",
    });
    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/media/product-demo")) {
        requests.push(path);
      }
    });
    await page.goto(localized(pathsConfig.index, locale));
    const video = page.locator("video");
    // The themed video replaces the empty server one on hydration.
    await expect(video).toHaveAttribute("poster", `${demo}.webp`);
    // Before Play: a page opened while the clip loads stalls ours in WebKit.
    const canPlay = await canPlayBareVideo(page, demo);
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveAccessibleName(videoTitle);
    await expect(video).toHaveJSProperty("paused", true);
    const control = page.getByRole("button", { name: play, exact: true });
    await page.locator("[data-preset]").last().focus();
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    await expect.poll(() => requests).toEqual([`${demo}.webp`]);
    await expect(video).not.toHaveAttribute("src");
    await page.keyboard.press("Enter");
    await expect(video).toHaveAttribute(
      "src",
      new RegExp(`^${demo}\\.(mp4|webm)$`),
    );
    await expect(video).toHaveJSProperty("paused", false);
    if (canPlay) {
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(0);
      expect(requests.slice(1).length).toBeGreaterThan(0);
      for (const path of requests.slice(1))
        expect([`${demo}.webm`, `${demo}.mp4`]).toContain(path);
    } else {
      // Only Playwright's WebKit may lack a media backend.
      expect(browserName).toBe("webkit");
      test.info().annotations.push({
        type: "no media backend",
        description: "This browser cannot play the clip on an empty page.",
      });
    }
    await expect(video).toHaveJSProperty("muted", true);
    await expect(video).toHaveJSProperty("loop", true);
    await expect(page.getByRole("button", { name: pause })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(video).toHaveJSProperty("paused", true);
    await expect(control).toBeFocused();
  });

  // #299: WebKit has no scroll anchoring, so a web font that swaps in after
  // the anchor landed re-wraps every section above it and carries the FAQ
  // off its landing (Safari CI, ar, first try only). The same in every
  // engine: anchoring off, and the faces held until the anchor has landed
  // on the fallback ones. Own test: a fresh document, no shared beforeEach.
  test(`fresh /${locale}#faq stays landed when web fonts swap in late`, async ({
    page,
  }) => {
    const heldFonts: Route[] = [];
    let isHoldingFonts = true;
    await page.route(/\.woff2$/, async (route) => {
      if (isHoldingFonts) heldFonts.push(route);
      else await route.continue();
    });
    await page.addInitScript(() => {
      const noAnchoring = new CSSStyleSheet();
      noAnchoring.replaceSync("html, body { overflow-anchor: none; }");
      document.adoptedStyleSheets = [noAnchoring];
    });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${localized(pathsConfig.index, locale)}#faq`, {
      waitUntil: "commit",
    });
    await expectLanded(page, "faq");

    isHoldingFonts = false;
    await Promise.all(heldFonts.map((route) => route.continue()));
    await page.waitForFunction(
      () =>
        document.readyState === "complete" &&
        document.fonts.status === "loaded",
    );
    await expectLanded(page, "faq");
  });

  // #299 on a phone: touch, mobile viewport and (where the engine supports
  // it) mobile layout, in every browser project. Firefox has no `isMobile`.
  test.describe(`on a phone (${locale})`, () => {
    test.use({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      isMobile: async ({ browserName }, use) => {
        await use(browserName !== "firefox");
      },
    });

    test(`fresh /${locale}#faq shows the FAQ heading under the header`, async ({
      page,
    }) => {
      await page.goto(`${localized(pathsConfig.index, locale)}#faq`);
      await expectHeadingClearOfHeader(page, "faq-title");
    });

    test("the mobile nav FAQ link shows the FAQ heading under the header", async ({
      page,
    }) => {
      await page.goto(localized(pathsConfig.index, locale));
      await page.locator("header button[aria-expanded]").last().tap();
      await page.getByRole("dialog").locator(`a[href$="#faq"]`).first().tap();
      await expectHeadingClearOfHeader(page, "faq-title");
    });
  });

  test.describe(`landing page (${locale})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(localized(pathsConfig.index, locale));
    });

    test("renders the localized hero with a sign-up CTA", async ({ page }) => {
      await expect(page.locator("html")).toHaveAttribute("dir", dir);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);

      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveCount(1);
      await expect(heading).toHaveText(h1);

      // The hero owns the ambient loop, even without reduced motion.
      await expect(page.locator("#product-demo")).toHaveJSProperty(
        "paused",
        true,
      );
      await expect(
        page.locator("#product-demo[src], #product-demo source"),
      ).toHaveCount(0);

      const hero = page.getByRole("region", { name: h1 });
      const primary = hero.getByRole("link", { name: cta, exact: true });
      await expect(primary).toHaveAttribute(
        "href",
        localized(pathsConfig.auth.register, locale),
      );

      // What happened after the click, for the failure message (a WebKit
      // flake left the URL unchanged: was anything requested at all?).
      const register = localized(pathsConfig.auth.register, locale);
      const events: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes(register)) {
          events.push(
            `request ${request.resourceType()} ${request.isNavigationRequest() ? "nav" : "fetch"} ${request.url()}`,
          );
        }
      });
      page.on("requestfailed", (request) => {
        if (request.url().includes(register)) {
          events.push(`failed ${request.failure()?.errorText ?? ""}`);
        }
      });
      page.on("response", (response) => {
        if (response.url().includes(register)) {
          events.push(`response ${response.status()}`);
        }
      });
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) events.push(`navigated ${frame.url()}`);
      });
      page.on("pageerror", (error) =>
        events.push(`pageerror ${error.message}`),
      );
      const hydrated = await primary.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      );

      await primary.click();
      try {
        await expect(page).toHaveURL(new RegExp(`${register}$`));
      } catch (error) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}\nReact props on the link before the click: ${hydrated}; after it: ${events.join(" | ") || "nothing"}`,
          { cause: error },
        );
      }
    });

    test("FAQ answers open and close from the keyboard", async ({ page }) => {
      const question = page.getByRole("button", { name: faq });
      const answerText = page.getByText(answer, { exact: false });

      await expect(question).toHaveAttribute("aria-expanded", "false");
      await expect(answerText).toBeHidden();

      await question.focus();
      await page.keyboard.press("Enter");
      await expect(question).toHaveAttribute("aria-expanded", "true");
      await expect(answerText).toBeVisible();

      await page.keyboard.press("Enter");
      await expect(question).toHaveAttribute("aria-expanded", "false");
      await expect(answerText).toBeHidden();
    });

    test("the server-rendered FAQ links its answer to the privacy policy", async ({
      page,
    }) => {
      await page.getByRole("button", { name: privacyFaq }).click();
      await expect(
        page.locator("#faq").getByRole("link", { name: privacyLink }),
      ).toHaveAttribute(
        "href",
        localized(pathsConfig.marketing.legal("privacy-policy"), locale),
      );
    });

    // #279: one tab list over the product windows, keyboard-operable in
    // both directions; every panel is server-rendered.
    test("feature tabs swap the product window from the keyboard", async ({
      page,
    }) => {
      const section = page.locator("#how-it-works");
      const list = section.getByRole("tablist");
      await list.scrollIntoViewIfNeeded();
      await expect(list.getByRole("tab")).toHaveText([...tabs]);

      const first = list.getByRole("tab", { name: tabs[0] });
      const last = list.getByRole("tab", { name: tabs[3] });
      await expect(first).toHaveAttribute("aria-selected", "true");
      await expect(section.getByText(lead)).toBeHidden();

      await first.focus();
      await page.keyboard.press("End");
      await expect(last).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(last).toHaveAttribute("aria-selected", "true");
      await expect(section.getByText(lead)).toBeVisible();

      // The "next" arrow follows the reading direction.
      await page.keyboard.press("Home");
      await page.keyboard.press(dir === "rtl" ? "ArrowLeft" : "ArrowRight");
      const answerTab = list.getByRole("tab", { name: tabs[1] });
      await expect(answerTab).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(answerTab).toHaveAttribute("aria-selected", "true");
      // WhatsApp stays "coming soon" until the claim is live (#112).
      await expect(
        section.getByRole("tabpanel").getByText(soon, { exact: true }),
      ).toBeVisible();
    });

    // Sections below the hero render lazily (content-visibility: auto); hash
    // targets must still land in view, clear of the sticky header.
    test("hash links land on their deferred sections", async ({
      page,
      context,
    }) => {
      // Desktop header link.
      await page.locator(`header a[href$="#how-it-works"]`).first().click();
      await expectClearOfHeader(page, "how-it-works");

      // Phone: through the hamburger menu.
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(localized(pathsConfig.index, locale));
      await page.locator("header button[aria-expanded]").last().click();
      await page.getByRole("dialog").locator(`a[href$="#faq"]`).first().click();
      await expectClearOfHeader(page, "faq");

      // Fresh document opened at the fragment: placeholder heights still
      // apply (#299: at 375px, the viewport the anchor is reported broken
      // on WebKit/Firefox mobile).
      const fresh = await context.newPage();
      await fresh.setViewportSize({ width: 375, height: 812 });
      await fresh.goto(`${localized(pathsConfig.index, locale)}#faq`);
      await expectClearOfHeader(fresh, "faq");
      await fresh.close();
    });

    test("publishes a self canonical and hreflang alternates", async ({
      page,
    }) => {
      const origin = (
        process.env.NEXT_PUBLIC_URL ?? new URL(page.url()).origin
      ).replace(/\/+$/, "");

      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${origin}/${locale}`,
      );
      for (const alt of ["ar", "en"]) {
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${alt}"]`),
        ).toHaveAttribute("href", `${origin}/${alt}`);
      }
    });
  });
}
