// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { HostedMessage } from "./hosted-message";

// Server rendering cannot wait for a lazy import. These messages must
// already have a complete bubble without even a Suspense fallback.
it.each([
  ["ما حالة الطلب ORD-42؟ **مرحبًا**", true, false, "default"],
  ["وصل طلبك إلى الفريق.", false, true, "outline"],
  [
    "I could not verify that from the available sources.",
    false,
    false,
    "secondary",
  ],
  ["أهلًا بك، كيف أساعدك؟", false, false, "secondary"],
] as const)(
  "renders %s without the rich renderer",
  (text, isUser, isHuman, variant) => {
    const markup = renderToStaticMarkup(
      <HostedMessage text={text} isUser={isUser} isHuman={isHuman} />,
    );
    const host = document.createElement("div");
    host.innerHTML = markup;
    expect(host.querySelector("template")).toBeNull();
    expect(
      host.querySelector("[data-slot=bubble]")?.getAttribute("data-variant"),
    ).toBe(variant);
    expect(host.querySelector('[dir="auto"]')?.textContent).toBe(text);
    if (isUser) expect(host.querySelector("bdi")?.textContent).toBe("ORD-42");
  },
);

it("upgrades a streamed reply to safe Markdown without interpreting visitor text", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = async (text: string, isUser = false) => {
    await act(async () => {
      root.render(
        <HostedMessage text={text} isUser={isUser} isHuman={false} />,
      );
    });
  };
  try {
    await render("تفاصيل الطلب");
    expect(host.textContent).toBe("تفاصيل الطلب");
    const reply =
      "تفاصيل الطلب **جاهزة** [الرابط](https://example.com/) ![وصف](https://example.com/a.png)";
    await render(reply);
    await act(() => vi.dynamicImportSettled());
    expect(
      host.querySelector("strong, [data-streamdown=strong]")?.textContent,
    ).toBe("جاهزة");
    expect(host.querySelector("a")?.href).toBe("https://example.com/");
    expect(host.querySelector("img")).toBeNull();
    await render(reply, true);
    expect(
      host.querySelector("strong, [data-streamdown=strong], a, img"),
    ).toBeNull();
    expect(host.textContent).toBe(reply);
  } finally {
    act(() => root.unmount());
  }
});

const read = (text: string, isUser: boolean, isHuman = false) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <HostedMessage text={text} isUser={isUser} isHuman={isHuman} />,
  );
  return host.querySelector('[dir="auto"]')?.textContent;
};

it("keeps a number and its unit on one line, in answers only", () => {
  expect(read("خلال 14 يومًا من التوصيل", false)).toBe(
    "خلال 14\u00a0يومًا من التوصيل",
  );
  expect(read("Within 14 days", true)).toBe("Within 14 days");
});

it("leaves out source markers in an AI answer only", () => {
  expect(read("Open daily [1].", false)).toBe("Open daily.");
  expect(read("Open daily [1].", true)).toBe("Open daily [1].");
  expect(read("Open daily [1].", false, true)).toBe("Open daily [1].");
});
