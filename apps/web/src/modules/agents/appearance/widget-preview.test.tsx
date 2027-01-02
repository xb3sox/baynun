// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePreviewPage, WidgetPreview } from "./widget-preview";

import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

type Props = Omit<
  ComponentProps<typeof WidgetPreview>,
  "page" | "onPageChange"
>;

function Preview(props: Props) {
  const [page, setPage] = usePreviewPage();
  return <WidgetPreview {...props} page={page} onPageChange={setPage} />;
}

describe("widget preview", () => {
  let host: HTMLDivElement;
  let root: Root;
  let isDeviceDark: boolean;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    isDeviceDark = false;
    vi.stubGlobal("matchMedia", () => ({
      matches: isDeviceDark,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (props: Partial<Props>) => {
    await act(async () =>
      root.render(
        <Preview
          color={null}
          theme="light"
          position="bottom-right"
          logo=""
          onLogoError={() => undefined}
          showBadge
          agentName="Bot"
          questions={[]}
          {...props}
        />,
      ),
    );
    const picture = host.querySelector<HTMLElement>(
      '[data-testid="widget-preview"]',
    );
    if (!picture) throw new Error("No picture");
    return picture;
  };

  it("is dark when chosen, or when the device is", async () => {
    expect((await render({ theme: "light" })).dataset.theme).toBe("light");
    expect((await render({ theme: "dark" })).dataset.theme).toBe("dark");
    expect((await render({ theme: "auto" })).dataset.theme).toBe("light");
    isDeviceDark = true;
    await act(async () => root.render(null));
    expect((await render({ theme: "auto" })).dataset.theme).toBe("dark");
  });

  it("turns with the page's language, as the widget does", async () => {
    const picture = await render({ position: "bottom-left" });
    expect(picture.dir).toBe("ltr");
    expect(picture.className).toContain("items-start");
    const arabic = [...host.querySelectorAll<HTMLElement>('[role="radio"]')][0];
    await act(async () => arabic?.click());
    expect(picture.dir).toBe("rtl");
    expect(picture.className).toContain("items-start");
  });

  it("shows the questions, the logo and the badge only when they are there", async () => {
    let picture = await render({ showBadge: false });
    expect(picture.textContent).toContain("previewMessage.en");
    expect(picture.textContent).not.toContain("Powered");
    // Nothing is typed yet, as on a customer's first visit.
    expect(picture.textContent).toContain("Write a message…");
    expect(picture.querySelector("img")).toBeNull();
    picture = await render({
      questions: ["  Delivery? ", ""],
      logo: "https://cdn.example/logo.png",
    });
    expect(picture.textContent).toContain("Delivery?");
    expect(picture.textContent).toContain("Powered");
    expect(picture.querySelector("img")).not.toBeNull();
  });
});
