// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SupportWidget } from "./support-widget";
import { SupportWidgetPresence } from "./support-widget-presence";

const mocks = vi.hoisted(() => ({
  env: {} as { SUPPORT_WIDGET_AGENT_ID?: string },
  locale: "ar",
}));

vi.mock("../../../../env.config", () => ({ default: mocks.env }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ "x-nonce": "test-nonce" })),
}));
vi.mock("~/lib/i18n", () => ({
  getLocale: () => Promise.resolve(mocks.locale),
}));

const ROOT_ID = "baynun-widget-root";
const BOOT_FLAG = "__baynunWidget";

/**
 * What widget.js mounts (apps/web/widget/src/index.ts): a root whose shadow
 * holds the launcher in the widget language. Not attached yet.
 */
const launcher = (lang = "ar") => {
  const element = document.createElement("div");
  element.id = ROOT_ID;
  const ui = document.createElement("div");
  ui.setAttribute("lang", lang);
  const button = document.createElement("button");
  button.className = "launcher";
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    const isOpen = button.getAttribute("aria-expanded") === "true";
    button.setAttribute("aria-expanded", String(!isOpen));
  });
  ui.append(button);
  element.attachShadow({ mode: "open" }).append(ui);
  return element;
};

/** widget.js booting from a script: it mounts in the script's language. */
const boot = (script: HTMLScriptElement | undefined) => {
  Reflect.set(window, BOOT_FLAG, true);
  const widget = launcher(script?.dataset.lang);
  document.body.append(widget);
  return widget;
};

const widgetScripts = () => [
  ...document.querySelectorAll<HTMLScriptElement>('script[src="/widget.js"]'),
];

const panelButton = (widget: HTMLElement) =>
  widget.shadowRoot?.querySelector<HTMLButtonElement>(".launcher");

const flushObservers = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const render = async () => {
  const { SupportWidget } = await import("./support-widget");
  const element = await SupportWidget();
  return element ? renderToStaticMarkup(element) : null;
};

describe("SupportWidget", () => {
  beforeEach(() => {
    vi.resetModules();
    delete mocks.env.SUPPORT_WIDGET_AGENT_ID;
    mocks.locale = "ar";
  });

  it("renders no script when SUPPORT_WIDGET_AGENT_ID is unset", async () => {
    expect(await render()).toBeNull();
  });

  it("renders no script when SUPPORT_WIDGET_AGENT_ID is blank", async () => {
    mocks.env.SUPPORT_WIDGET_AGENT_ID = "   ";

    expect(await render()).toBeNull();
  });

  it.each(["ar", "en"])(
    "loads widget.js for the agent in the page language (%s), with the CSP nonce",
    async (locale) => {
      mocks.env.SUPPORT_WIDGET_AGENT_ID = " agent_support ";
      mocks.locale = locale;

      const html = await render();

      expect(html).toMatch(/^<script [^>]*><\/script>$/);
      expect(html).toContain('src="/widget.js"');
      expect(html).toContain('data-agent-id="agent_support"');
      expect(html).toContain(`data-lang="${locale}"`);
      expect(html).toContain('nonce="test-nonce"');
      expect(html).toContain("async");
    },
  );
});

// One module instance (its state is per document), so every test ends with
// the page shown and no launcher left to park for the next one.
describe("SupportWidgetPresence", () => {
  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    Reflect.deleteProperty(window, BOOT_FLAG);
  });

  const setup = () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    return {
      show: (page = "contact", lang = "ar") =>
        act(async () => {
          root.render(
            <SupportWidgetPresence
              key={page}
              agentId="agent_support"
              lang={lang}
            />,
          );
        }),
      leave: () =>
        act(async () => {
          root.render(null);
        }),
      unmount: () =>
        act(async () => {
          document.getElementById(ROOT_ID)?.remove();
          root.unmount();
        }),
    };
  };

  it("hides the launcher on pages without it and brings the same one back", async () => {
    const page = setup();
    await page.show();
    const widget = launcher();
    document.body.append(widget);

    await page.leave();
    expect(document.getElementById(ROOT_ID)).toBeNull();

    await page.show();
    expect(document.getElementById(ROOT_ID)).toBe(widget);
    await page.unmount();
  });

  it("hides a launcher that mounts after the visitor left the page", async () => {
    const page = setup();
    await page.show();
    await page.leave();

    const widget = launcher();
    document.body.append(widget);
    await flushObservers();
    expect(document.getElementById(ROOT_ID)).toBeNull();

    await page.show();
    expect(document.getElementById(ROOT_ID)).toBe(widget);
    await page.unmount();
  });

  it("waits while the consent card is open, then brings the same one back", async () => {
    const card = document.createElement("div");
    card.dataset.testid = "consent-banner-root";
    document.body.append(card);
    const page = setup();
    await page.show();
    const widget = launcher();
    document.body.append(widget);
    await flushObservers();
    expect(document.getElementById(ROOT_ID)).toBeNull();

    card.remove();
    await flushObservers();
    expect(document.getElementById(ROOT_ID)).toBe(widget);
    await page.unmount();
  });

  it("keeps the launcher in place between pages that show it", async () => {
    const page = setup();
    await page.show("docs");
    const widget = launcher();
    document.body.append(widget);
    const remove = vi.spyOn(widget, "remove");

    // The next page mounts in the same commit the previous one unmounts.
    await page.show("contact");
    await flushObservers();

    expect(remove).not.toHaveBeenCalled();
    expect(document.getElementById(ROOT_ID)).toBe(widget);
    await page.unmount();
  });

  it("relaunches the widget in the new language after a language switch", async () => {
    const page = setup();
    await page.show("contact", "ar");
    const widget = launcher("ar");
    document.body.append(widget);
    Reflect.set(window, BOOT_FLAG, true);
    const button = panelButton(widget);
    button?.click();
    const close = vi.fn<() => void>();
    button?.addEventListener("click", close);

    await page.show("contact", "en");

    expect(widget.isConnected).toBe(false);
    // The old copy's panel is closed, so it stops polling for replies.
    expect(close).toHaveBeenCalledOnce();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(Reflect.has(window, BOOT_FLAG)).toBe(false);
    const [script] = widgetScripts();
    expect(script?.async).toBe(true);
    expect(script?.dataset).toMatchObject({
      agentId: "agent_support",
      lang: "en",
    });

    // Once it mounts, the new launcher stays.
    const relaunched = boot(script);
    await page.show("docs", "en");
    expect(document.getElementById(ROOT_ID)).toBe(relaunched);
    expect(widgetScripts()).toHaveLength(1);
    await page.unmount();
  });

  it("relaunches a hidden widget shown again in another language", async () => {
    const page = setup();
    await page.show("contact", "ar");
    const widget = launcher("ar");
    document.body.append(widget);
    await page.leave();

    await page.show("contact", "en");

    expect(widget.isConnected).toBe(false);
    expect(document.getElementById(ROOT_ID)).toBeNull();
    expect(widgetScripts().map((script) => script.dataset.lang)).toEqual([
      "en",
    ]);
    await page.unmount();
  });

  it("mounts a widget that is still loading in the new language", async () => {
    const pending = document.createElement("script");
    pending.src = "/widget.js";
    pending.dataset.lang = "ar";
    document.head.append(pending);
    const page = setup();
    await page.show("contact", "ar");

    await page.show("contact", "en");

    // widget.js reads data-lang from its script when the launcher mounts.
    expect(widgetScripts()).toEqual([pending]);
    expect(pending.dataset.lang).toBe("en");
    await page.unmount();
  });
});

// The statically imported modules: the same presence state as above.
describe("SupportWidget language switch", () => {
  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    mocks.env.SUPPORT_WIDGET_AGENT_ID = "agent_support";
  });

  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    Reflect.deleteProperty(window, BOOT_FLAG);
  });

  // Next keeps the document on a switch from /ar/contact to /en/contact, and
  // React loads an async script once per src.
  it("shows the widget in the page language after each client-side switch", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const visit = async (locale: string) => {
      mocks.locale = locale;
      const element = await SupportWidget();
      await act(async () => {
        root.render(element);
      });
      const script = widgetScripts().at(-1);
      return script && !Reflect.has(window, BOOT_FLAG) ? boot(script) : null;
    };
    const language = () =>
      document
        .getElementById(ROOT_ID)
        ?.shadowRoot?.querySelector("[lang]")
        ?.getAttribute("lang");

    await visit("ar");
    expect(language()).toBe("ar");

    await visit("en");
    expect(language()).toBe("en");

    await visit("ar");
    expect(language()).toBe("ar");
    expect(widgetScripts()).toHaveLength(3);

    await act(async () => {
      root.unmount();
    });
  });
});
