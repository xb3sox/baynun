// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";

import { AgreementCheckbox } from "./agreement-checkbox";

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    children,
    ...props
  }: {
    children: ReactNode;
    href: string;
    target?: string;
  }) => <a {...props}>{children}</a>,
}));

/** The three places that ask it use this one form control. */
describe("AgreementCheckbox", () => {
  let host: HTMLDivElement;
  let root: Root;
  const sent = vi.fn<(version: FormDataEntryValue | null) => void>();

  const box = () => host.querySelector<HTMLElement>('[role="checkbox"]');
  const send = () => act(() => host.querySelector("form")?.requestSubmit());

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    sent.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root.render(
        <form
          onSubmit={(event) => {
            event.preventDefault();
            sent(new FormData(event.currentTarget).get("agreementVersion"));
          }}
        >
          <AgreementCheckbox id="terms" />
        </form>,
      ),
    );
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("is never ticked by itself, and stops the form until it is", () => {
    expect(box()?.getAttribute("aria-checked")).toBe("false");
    send();
    expect(sent).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "agreement.required",
    );
    expect(document.activeElement).toBe(box());
  });

  it("sends the version that was on the screen", () => {
    act(() => box()?.click());
    send();
    expect(sent).toHaveBeenCalledWith(CURRENT_AGREEMENT?.version);
  });

  it("ticks from anywhere on its line, which holds no link", () => {
    const label = host.querySelector("label");
    expect(label?.textContent).toBe("agreement.accept");
    expect(label?.querySelector("a")).toBeNull();
    act(() => label?.click());
    expect(box()?.getAttribute("aria-checked")).toBe("true");
  });

  it("opens the agreement beside the form, and ticks nothing by that", () => {
    const [link, ...others] = host.querySelectorAll("a");
    expect(others).toEqual([]);
    expect(link?.getAttribute("href")).toBe(
      pathsConfig.marketing.legal(CURRENT_AGREEMENT?.slug ?? ""),
    );
    expect(link?.getAttribute("target")).toBe("_blank");
    act(() => link?.click());
    expect(box()?.getAttribute("aria-checked")).toBe("false");
  });
});
