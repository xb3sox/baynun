import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

import { localized } from "../constants";

import type { MatrixRoute, MatrixTheme } from "../routes";
import type { tokenBaseline } from "./ux-gates";

/** WCAG 2.0/2.1/2.2 A and AA rules. */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** next-themes reads its choice from this localStorage key. */
const THEME_STORAGE_KEY = "theme";

/** Pins the theme for every document the page loads. */
export const pinTheme = async (page: Page, theme: MatrixTheme) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [THEME_STORAGE_KEY, theme] as const,
  );
};

/**
 * Latin words an Arabic page may show (#357): the brand, file formats,
 * key names and other terms that stay in Latin in Arabic UI.
 */
const ARABIC_LATIN_ALLOWED = [
  "Baynun",
  "WhatsApp",
  "Ctrl",
  "PDF",
  "CSV",
  "JSON",
  "API",
  "MCP",
  "URL",
  "UTC",
  "English",
  // Platforms, apps and protocols named in setup and security help.
  "HTML",
  "body",
  "WordPress",
  "Shopify",
  "Webflow",
  // Automation platforms named in the Zapier guide (#495).
  "Zapier",
  "Make",
  "Meta",
  "Webhook",
  "PIN",
  "TOTP",
  "Google",
  // Knowledge connectors (#513).
  "Notion",
  "Drive",
  "Authenticator",
  "Okta",
  "Verify",
  // The changelog: its feed, and the Telegram bot that issues tokens.
  "RSS",
  "BotFather",
  // Webhook and HTTP action settings.
  "HTTP",
  "HTTPS",
  "POST",
];

interface RouteCheck {
  locale: string;
  dir: string;
  theme: MatrixTheme;
  viewport: string;
  route: MatrixRoute;
  /** Fail on Latin UI text in Arabic (#357). */
  checkLatin?: boolean;
  /** Token drift baseline of this test (#357), from `tokenBaseline`. */
  tokens?: ReturnType<typeof tokenBaseline>;
}

/**
 * WCAG 1.4.11 (#271), which axe does not check: every visible form control
 * (field, select, checkbox, radio, switch, OTP slot) draws its edge, or its
 * fill, at 3:1 or more against the surface around it. Lists the failures as
 * "control ratio".
 */
const findLowContrastControls = (page: Page) =>
  page.evaluate(() => {
    const CONTROLS =
      "input:not([type=hidden],[type=checkbox],[type=radio],[data-slot=input-group-control]),textarea:not([data-slot=input-group-control]),[role=checkbox],[role=radio],[role=switch],[data-slot=select-trigger],[data-slot=input-group],[data-slot=input-otp-slot]";
    // A choice in a segmented control is named by its text (axe checks that
    // contrast); the edge of the chosen one shows the state, so it must pass.
    const UNCHOSEN = "[data-slot=segmented-option]:not([data-checked])";
    type Rgba = [number, number, number, number];
    const pixel = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    });
    if (!pixel) return [];
    const parse = (color: string): Rgba => {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = pixel.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate serializes this callback alone
    const over = (top: Rgba, bottom: Rgba): Rgba => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
      1,
    ];
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate serializes this callback alone
    const channel = (v: number) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
    const luminance = ([r, g, b]: Rgba) =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const ratio = (a: Rgba, b: Rgba) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    };
    /** The opaque colour behind an element: its ancestors' fills, composited. */
    const surface = (element: Element | null) => {
      const layers: Rgba[] = [];
      for (let node = element; node; node = node.parentElement) {
        const fill = parse(getComputedStyle(node).backgroundColor);
        if (fill[3] > 0) layers.unshift(fill);
        if (fill[3] === 1) break;
      }
      return layers.reduce<Rgba>(
        (base, fill) => over(fill, base),
        [255, 255, 255, 1],
      );
    };

    const failures: string[] = [];
    for (const control of document.querySelectorAll(CONTROLS)) {
      const { width, height } = control.getBoundingClientRect();
      // Visually hidden inputs (sr-only) draw nothing; their label does.
      if (width < 4 || height < 4) continue;
      if (control.closest("[aria-hidden=true],[inert]")) continue;
      if (control.matches(UNCHOSEN)) continue;
      const style = getComputedStyle(control);
      if (style.visibility === "hidden") continue;
      const outside = surface(control.parentElement);
      const fill = over(parse(style.backgroundColor), outside);
      const edge = parse(style.borderTopColor);
      const best = Math.max(
        ratio(fill, outside),
        parseFloat(style.borderTopWidth) > 0 && edge[3] > 0
          ? ratio(over(edge, fill), outside)
          : 0,
      );
      if (best < 3) {
        const name =
          control.getAttribute("data-slot") ??
          control.getAttribute("role") ??
          control.getAttribute("type") ??
          control.tagName.toLowerCase();
        failures.push(`${name} ${best.toFixed(2)}`);
      }
    }
    return failures;
  });

/** More stops than any page has: reaching it means focus never left a loop. */
const MAX_TAB_STOPS = 250;
/** Fewer stops than any real page has (skip link, logo, nav). */
const MIN_TAB_STOPS = 3;
/**
 * Limit for one route's keyboard walk (a few seconds normally). WebKit's page
 * sometimes hangs: fail that route, not after the whole test's budget.
 */
export const ROUTE_WALK_TIMEOUT = 60_000;

/**
 * Keyboard pass (#946, WCAG 2.1.2, 2.4.3, 2.4.7): Tabs through the whole page
 * from the top and lists every stop that shows no focus indicator (a solid
 * outline of 2 px or more, or an outline or shadow that appears on focus on
 * the element, its ::after (a row's link rings the whole row) or a near ancestor), sits off screen, or holds focus. Fails
 * with "trap" when focus never leaves the page or loops early.
 */
export const findKeyboardIssues = async (
  page: Page,
  minStops = MIN_TAB_STOPS,
) => {
  const issues: string[] = [];
  let last = "the page start";
  const isFirefox =
    page.context().browser()?.browserType().name() === "firefox";
  // `load` fires before React finishes hydrating streamed dashboards: a Tab
  // pressed while client components swap in (a Modal trigger turning from
  // Drawer into Dialog, say) can drop focus to <body>. Start once the DOM
  // has been quiet for a moment.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let timer = setTimeout(done, 500);
        const cap = setTimeout(done, 10_000);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(done, 500);
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        function done() {
          observer.disconnect();
          clearTimeout(timer);
          clearTimeout(cap);
          resolve();
        }
      }),
  );
  await page.evaluate(() => {
    // blur() keeps Chrome's sequential focus starting point where focus
    // was (an autofocused composer, say), so the first Tab would start
    // mid-page. Focusing an untabbable anchor at the top of <body> moves
    // that starting point to the page's start.
    const anchor = document.createElement("span");
    anchor.tabIndex = -1;
    document.body.prepend(anchor);
    anchor.focus({ preventScroll: true });
    // Smooth scrolling would leave a stop mid-scroll when it is measured.
    document.documentElement.style.scrollBehavior = "auto";
    window.scrollTo(0, 0);
    // Rings that fade in (`transition-all`) would read as missing when
    // measured right after Tab. Transitions only: some UI waits for an
    // `animationend` before it becomes focusable. A constructed sheet is
    // not subject to CSP.
    const still = new CSSStyleSheet();
    still.replaceSync("*,*::before,*::after{transition:none!important}");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
  });

  for (let stop = 0; stop < MAX_TAB_STOPS; stop++) {
    await page.keyboard.press("Tab");
    const result = await page.evaluate(async (index) => {
      const element = document.activeElement;
      if (!element || element === document.body)
        return { end: true, on: element ? "body" : "nothing" };
      // Focus is inside an embedded frame (widget preview): its own document.
      if (element.tagName === "IFRAME") return { end: false };
      const seen = element.getAttribute("data-e2e-tab-stop");
      const name = `${element.tagName.toLowerCase()} "${(
        element.getAttribute("aria-label") ??
        (element as HTMLElement).innerText ??
        ""
      )
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 30)}"`;
      // Back on a stop already seen: the walk wrapped. Back at the first
      // stop is the page's natural end; anywhere else, focus looped early.
      if (seen !== null) {
        const at = Number(seen);
        // Date and time inputs take one Tab per segment (hour, minute,
        // AM/PM) while staying the active element: not a trap.
        const segmented =
          element instanceof HTMLInputElement &&
          /^(date|time|datetime-local|month|week)$/.test(element.type);
        if (segmented && at === index - 1) {
          element.setAttribute("data-e2e-tab-stop", String(index));
          return { end: false };
        }
        // Firefox without a toolbar keeps focus on the last stop when there is
        // nothing left to Tab to: the page's end, unless a later control was
        // never reached.
        const unreached = [
          ...document.querySelectorAll<HTMLElement>(
            "a[href],button,input,select,textarea,summary,iframe,[tabindex]",
          ),
        ].some(
          (node) =>
            node.tabIndex >= 0 &&
            !node.matches(":disabled,[data-e2e-tab-stop]") &&
            !node.closest("[inert]") &&
            node.checkVisibility({ visibilityProperty: true }) &&
            !!(
              element.compareDocumentPosition(node) &
              Node.DOCUMENT_POSITION_FOLLOWING
            ),
        );
        const stuck = at === index - 1;
        return { end: true, stuck, looped: at > 0, unreached, name };
      }
      element.setAttribute("data-e2e-tab-stop", String(index));

      const chain: Element[] = [];
      for (
        let node: Element | null = element;
        node && chain.length < 4;
        node = node.parentElement
      ) {
        chain.push(node);
      }
      // A solid outline of 2 px or more, or a box-shadow ring.
      const look = () =>
        [
          ...chain.map((node) => getComputedStyle(node)),
          getComputedStyle(element, "::after"),
        ].map((style) => {
          // A pseudo-element without content is not drawn.
          if (style.content === "none" || style.display === "none")
            return { outline: "", shadow: "none" };
          const outline =
            style.outlineStyle !== "none" &&
            style.outlineStyle !== "auto" &&
            parseFloat(style.outlineWidth) >= 2
              ? `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`
              : "";
          return { outline, shadow: style.boxShadow };
        });
      const focused = look();
      (element as HTMLElement).blur();
      const blurred = look();
      (element as HTMLElement).focus();
      const visible =
        !!focused[0]?.outline ||
        focused.some(
          ({ outline, shadow }, i) =>
            (!!outline && outline !== blurred[i]?.outline) ||
            (shadow !== "none" && shadow !== blurred[i]?.shadow),
        );

      const isOnScreen = () => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.bottom > 0 &&
          box.right > 0 &&
          box.top < window.innerHeight &&
          box.left < window.innerWidth
        );
      };
      // Safari scrolls the focused element into view a moment after Tab.
      const deadline = performance.now() + 1000;
      while (!isOnScreen() && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const onScreen = isOnScreen();
      return {
        end: false,
        name,
        visible,
        onScreen,
      };
    }, stop);

    if (result.end) {
      // Focus never reached the page (or barely): the walk proved nothing.
      if (stop < minStops)
        issues.push(
          `only ${stop} Tab stops: after ${last}, focus went to ${result.on ?? result.name}`,
        );
      if (result.stuck) {
        // A page with one stop wraps straight back to it (`minStops` 1).
        if (result.unreached || (!isFirefox && stop > 1))
          issues.push(`stuck on ${result.name}`);
      } else if (result.looped)
        issues.push(`trap: focus looped back to ${result.name}`);
      return issues;
    }
    if (result.visible === false)
      issues.push(`no focus indicator: ${result.name}`);
    if (result.onScreen === false) issues.push(`off screen: ${result.name}`);
    if (result.name) last = result.name;
  }
  issues.push(`trap: focus still on the page after ${MAX_TAB_STOPS} stops`);
  return issues;
};

/**
 * Visible Latin words on the page, outside code, inputs, `<bdi>`, `dir="ltr"`,
 * `translate="no"` and Unicode isolates (user data, emails, numbers).
 */
const findLatinText = (page: Page) =>
  page.evaluate(() => {
    const SKIP =
      "script,style,code,pre,kbd,samp,bdi,[dir=ltr],[dir=auto],[translate=no],input,textarea,select,svg,[aria-hidden=true]";
    const found = new Set<string>();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      if (!element || element.closest(SKIP)) continue;
      if (element.getClientRects().length === 0) continue;
      const text = (walker.currentNode.textContent ?? "")
        // First-strong isolates wrap interpolated user data.
        .replace(/\u2068[^\u2069]*\u2069/g, " ")
        .replace(
          /\S+@\S+|https?:\/\/\S*|[\w*-]+(?:\.[\w-]+)+|localhost(?::\d+)?/g,
          " ",
        );
      for (const match of text.matchAll(/[A-Za-z][A-Za-z'’-]{2,}/g)) {
        found.add(match[0]);
      }
    }
    return [...found];
  });

/** Opens a route in a locale and waits for its content and fonts. */
export const openRoute = async (
  page: Page,
  route: MatrixRoute,
  locale: string,
  label: string,
) => {
  await page.goto(localized(route.path, locale));
  await page.waitForLoadState("load");
  if (route.ready) {
    await expect
      .soft(page.locator(route.ready).first(), `${label}: content`)
      .toBeVisible({ timeout: 15_000 });
  }
  // Client tables load behind skeletons: check the page, not its loading state.
  const skeletons = page
    .locator("[data-slot=skeleton]")
    .filter({ visible: true });
  if (route.lazySection === "load") {
    // Again until it loads: sections above it grow as they come into view.
    // Not scrollIntoViewIfNeeded: it left the page where it was in WebKit.
    await expect
      .configure({ soft: true })
      .poll(
        async () => {
          await page.evaluate(() =>
            document
              .querySelector("[data-slot=skeleton]")
              ?.scrollIntoView({ block: "center", behavior: "instant" }),
          );
          return skeletons.count();
        },
        { message: `${label}: section still loading`, timeout: 15_000 },
      )
      .toBe(0);
    // The error page has no skeletons either.
    await expect
      .soft(page.locator("#waitlist form"), `${label}: waitlist form`)
      .toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  } else if (!route.lazySection) {
    await expect
      .soft(skeletons, `${label}: still loading`)
      .toHaveCount(0, { timeout: 15_000 });
  }
  await page.evaluate(() => document.fonts.ready);
};

/**
 * Names the innermost element that makes the page too wide: without it, the
 * page fits. Its own box may fit (a drawn line or a clipped text does not).
 */
const findWideElement = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const fitsWithout = (element: HTMLElement) => {
      const { display } = element.style;
      element.style.display = "none";
      const fits = root.scrollWidth <= root.clientWidth;
      element.style.display = display;
      return fits;
    };
    const path: string[] = [];
    let current: HTMLElement | undefined = document.body;
    while (current) {
      const { left, right } = current.getBoundingClientRect();
      path.push(
        `${current.tagName}.${current.className} ${Math.round(left)}..${Math.round(right)}`,
      );
      current = [...current.children]
        .filter((child) => child instanceof HTMLElement)
        .find(fitsWithout);
    }
    return path.slice(-4).join(" > ");
  });

/**
 * Opens one route of the matrix and checks it without stopping the test
 * (soft assertions, so one run reports every failing route): locale and
 * direction, theme, no horizontal overflow, no axe violations, Latin text
 * in Arabic and token drift. Attaches a full-page
 * screenshot to the report, which CI uploads as an artifact.
 */
export const checkRoute = async (
  page: Page,
  testInfo: TestInfo,
  {
    locale,
    dir,
    theme,
    viewport,
    route,
    checkLatin = false,
    tokens,
  }: RouteCheck,
) => {
  const label = `${locale}-${theme}-${viewport}-${route.name}`;
  await openRoute(page, route, locale, label);

  const html = page.locator("html");
  await expect.soft(html, `${label}: dir`).toHaveAttribute("dir", dir);
  await expect.soft(html, `${label}: lang`).toHaveAttribute("lang", locale);
  if (theme === "dark") {
    await expect.soft(html, `${label}: theme`).toHaveClass(/\bdark\b/);
  } else {
    await expect.soft(html, `${label}: theme`).not.toHaveClass(/\bdark\b/);
  }

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  const wide = scrollWidth > clientWidth ? await findWideElement(page) : "";
  expect
    .soft(scrollWidth, `${label}: horizontal overflow (${page.url()}) ${wide}`)
    .toBeLessThanOrEqual(clientWidth);

  // WCAG 2.2 AA (#96): every violation fails the route, listed as
  // "rule (impact): selectors" so the report says what to fix. Polled: some
  // ARIA wiring (Base UI's checkbox labels) lands only after hydration.
  await expect
    .configure({ soft: true })
    .poll(
      async () => {
        const { violations } = await new AxeBuilder({ page })
          .withTags(AXE_TAGS)
          .analyze();
        return violations.map(
          (v) =>
            `${v.id} (${v.impact ?? "n/a"}): ${v.nodes
              .slice(0, 5)
              .map((n) => n.target.join(" "))
              .join(", ")}`,
        );
      },
      { message: `${label}: axe (${page.url()})`, timeout: 10_000 },
    )
    .toEqual([]);

  // Client cards (the deploy page's appearance form) render once their data
  // arrives.
  await page
    .waitForLoadState("networkidle", { timeout: 5_000 })
    .catch(() => undefined);
  expect
    .soft(
      await findLowContrastControls(page),
      `${label}: control edges below 3:1 (${page.url()})`,
    )
    .toEqual([]);

  // i18n (#357): an Arabic page shows no Latin UI text beyond the allow-list.
  if (checkLatin && locale === "ar") {
    const allowed = new Set([
      ...ARABIC_LATIN_ALLOWED,
      ...(route.latinNames ?? []),
    ]);
    const latin = (await findLatinText(page)).filter(
      (word) => !allowed.has(word),
    );
    expect.soft(latin, `${label}: Latin text in Arabic`).toEqual([]);
  }

  // A very tall page can exceed the full-page capture limit: fall back to
  // the viewport rather than fail the route.
  const screenshot = await page
    .screenshot({ fullPage: true })
    .catch(() => page.screenshot());
  await testInfo.attach(`${label}.png`, {
    body: screenshot,
    contentType: "image/png",
  });

  // Token drift (#357): no colour, radius or font size beyond the baseline.
  // Last: it settles running animations, which changes the page.
  if (!route.skipTokens) await tokens?.check(page, route, label);
};
