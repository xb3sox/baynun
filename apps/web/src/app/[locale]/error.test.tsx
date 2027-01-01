// @vitest-environment jsdom
import { act, cloneElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import ErrorPage from "./error";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => `t:${key}` }),
  Trans: ({
    i18nKey,
    components,
  }: {
    i18nKey: string;
    components: { support: React.ReactElement<React.PropsWithChildren> };
  }) => (
    <>
      {`t:${i18nKey}`}
      {cloneElement(components.support, {}, i18nKey)}
    </>
  ),
}));
vi.mock("@workspace/monitoring-web", () => ({
  captureException: vi.fn<() => void>(),
}));
// The test runner does not draw SVG files.
vi.mock("~/modules/common/wordmark", () => ({
  Logo: ({ name }: { name: string }) => <span>{name}</span>,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

/** As Next's own: a retry lasts until the server has answered. */
let answer = () => {};
const retry = vi.fn<() => Promise<void>>(
  () =>
    new Promise((resolve) => {
      answer = resolve;
    }),
);

const render = (error: Error & { digest?: string }) =>
  renderToStaticMarkup(<ErrorPage error={error} retry={() => undefined} />);

describe("locale error boundary", () => {
  it("never shows the raw error message", () => {
    const html = render(
      Object.assign(
        new Error("Minified React error #441; visit https://react.dev"),
        { digest: "4287786284" },
      ),
    );
    expect(html).not.toContain("Minified React error");
    expect(html).not.toContain("react.dev");
  });

  it("has one heading, a retry and a way home", () => {
    const html = render(new Error("x"));
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("t:error.page.title</h1>");
    expect(html).toContain("t:error.page.retry</button>");
    expect(html).toContain("t:goBackHome");
  });

  it("says whose page it is, since the header is gone with the page", () => {
    expect(render(new Error("x"))).toContain("t:wordmark");
  });

  it("opens an email to support that names the failure", () => {
    const html = render(
      Object.assign(new Error("connect ECONNREFUSED"), { digest: "42 & 87" }),
    );
    expect(html).toContain(
      'href="mailto:support@baynun.com?subject=t%3Aerror.page.title%20%C2%B7%2042%20%26%2087"',
    );
    expect(render(new Error("connect ECONNREFUSED"))).toContain(
      'href="mailto:support@baynun.com?subject=t%3Aerror.page.title"',
    );
  });

  it("shows that a retry is running", async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(<ErrorPage error={new Error("x")} retry={retry} />));
    const button = host.querySelector("button");

    await act(async () => button?.click());
    await act(async () => button?.click());
    expect(retry).toHaveBeenCalledOnce();
    expect(button?.querySelector('[data-slot="spinner"]')).not.toBeNull();
    expect(button?.textContent).toBe("t:error.page.retry");
    // Off, but not `disabled`: a browser takes the focus from those.
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    expect(button?.disabled).toBe(false);

    await act(async () => answer());
    expect(button?.querySelector('[data-slot="spinner"]')).toBeNull();
    await act(async () => button?.click());
    expect(retry).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  it("offers the way on first, then the code and whom to send it to", () => {
    const html = render(
      Object.assign(new Error("x"), { digest: "4287786284" }),
    );
    const order = [
      "t:error.page.title</h1>",
      "t:error.page.retry",
      "t:goBackHome",
      "t:error.reference",
      '<code dir="ltr">4287786284</code>',
      "t:error.page.sendCode",
    ].map((part) => html.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it("asks for no code when there is none", () => {
    const html = render(new Error("boom"));
    expect(html).toContain("t:error.page.description");
    expect(html).not.toContain("t:error.page.sendCode");
    expect(html).not.toContain("t:error.reference");
    expect(html).not.toContain("boom");
  });
});
