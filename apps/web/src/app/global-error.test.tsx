// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OUTLINES } from "~/modules/common/wordmark";

import GlobalError from "./global-error";

vi.mock("@workspace/monitoring-web", () => ({
  captureException: vi.fn<() => void>(),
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
  renderToStaticMarkup(<GlobalError error={error} retry={() => undefined} />);

/** The shapes in an SVG file. */
const drawn = (path: string) =>
  readFileSync(path, "utf8").match(/ d="[^"]+"/g) ?? [];

describe("global error page", () => {
  it("speaks both languages and offers a retry", () => {
    const html = render(new Error("x"));
    expect(html).toContain('<html lang="ar" dir="rtl"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("تعذّر عرض هذه الصفحة");
    expect(html).toContain("We could not show this page");
    expect(html).toMatch(/<button[^>]*>إعادة المحاولة · .*Try again/);
    // The layout that sets these is the part that failed.
    expect(html).toContain("<title>");
    expect(html).toContain('name="viewport"');
  });

  it("says whose page it is, in the logo's own shapes", () => {
    expect(render(new Error("x"))).toMatch(
      /<img src="\/images\/logo-ar\.svg" alt="بَيْنُون"/,
    );
    expect(drawn("public/images/logo-ar.svg")).toEqual([
      ...drawn("../../packages/ui/shared/src/assets/svg/logo.svg"),
      ` d="${OUTLINES.ar.path}"`,
    ]);
  });

  it("leads home and to support, with the code already in the email", () => {
    const html = render(Object.assign(new Error("x"), { digest: "42 & 87" }));
    expect(html).toMatch(/<a href="\/"[^>]*>الرئيسية · .*Home/);
    expect(html).toContain(
      'href="mailto:support@baynun.com?subject=Baynun%20%C2%B7%2042%20%26%2087"',
    );
    expect(html).toContain("Send this code to support");

    const noCode = render(new Error("x"));
    expect(noCode).toContain('href="mailto:support@baynun.com?subject=Baynun"');
    expect(noCode).toContain("Contact support");
    expect(noCode).not.toContain("Send this code");
  });

  it("says that a retry is running", async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document);
    act(() =>
      root.render(<GlobalError error={new Error("x")} retry={retry} />),
    );
    const button = document.querySelector("button");

    await act(async () => button?.click());
    await act(async () => button?.click());
    expect(retry).toHaveBeenCalledOnce();
    expect(button?.textContent).toBe("جارٍ إعادة المحاولة · Trying again");
    // Off, but not `disabled`: a browser takes the focus from those.
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    expect(button?.disabled).toBe(false);

    await act(async () => answer());
    expect(button?.textContent).toBe("إعادة المحاولة · Try again");
    await act(async () => button?.click());
    expect(retry).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  it("shows the digest, never the error's own words", () => {
    const html = render(
      Object.assign(new Error("connect ECONNREFUSED 10.0.0.4"), {
        digest: "4287786284",
      }),
    );
    expect(html).toContain("4287786284");
    expect(html).not.toContain("ECONNREFUSED");
  });

  it("hides the reference when there is no digest", () => {
    expect(render(new Error("x"))).not.toContain("Reference");
  });
});
