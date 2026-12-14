import {
  expect,
  type ConsoleMessage,
  type Frame,
  type Locator,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

/**
 * Fills a password field and waits until React has hydrated the form.
 *
 * The show-password toggle next to the field is disabled while the value is
 * empty, and only React enables it. Once it is enabled, React owns the form,
 * so the submit goes through React rather than a native form post. WebKit
 * hydrates later than Chromium, and a click before hydration was lost.
 */
export const fillPasswordWhenHydrated = async (
  page: Page,
  field: Locator,
  value: string,
  toggleName: string | RegExp = "Show password",
) =>
  fillWhenHydrated(
    page,
    field,
    value,
    page.getByRole("button", { name: toggleName }),
  );

/**
 * Fills `field` until `ready` (a control only React enables once it holds
 * the value, e.g. a Send button) is enabled: React has hydrated and owns
 * the value, so a following Enter or click goes through React.
 *
 * On failure the error lists what the page reported meanwhile (page errors,
 * failed or rejected requests, document loads), so a page that never
 * hydrates explains itself.
 */
export const fillWhenHydrated = async (
  page: Page,
  field: Locator,
  value: string,
  ready: Locator,
) => {
  const events: string[] = [];
  const onPageError = (error: Error) =>
    events.push(`pageerror: ${error.name}: ${error.message}`);
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === "error") events.push(`console: ${message.text()}`);
  };
  const onResponse = (response: Response) => {
    if (response.status() >= 400) {
      events.push(`response ${response.status()}: ${response.url()}`);
    }
  };
  const onFailed = (request: Request) =>
    events.push(
      `requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`,
    );
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) events.push(`navigated: ${frame.url()}`);
  };
  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  page.on("framenavigated", onNavigated);
  try {
    await expect(async () => {
      // Clear first: a fill before hydration leaves the value in the DOM,
      // React's input tracker adopts it on hydration, and refilling the same
      // value then fires no change, so React state stays empty (seen in
      // WebKit, which hydrates later: the control never enabled).
      await field.clear();
      await field.fill(value);
      await expect(ready).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
  } catch (error) {
    const context = events.length
      ? events.map((line) => line.slice(0, 300)).join("\n  ")
      : "(no page errors, failed requests or navigations)";
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nWhile waiting, the page reported:\n  ${context}`,
      { cause: error },
    );
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
    page.off("framenavigated", onNavigated);
  }
};
