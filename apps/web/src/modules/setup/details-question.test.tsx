// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { DetailsQuestion } from "./details-question";
import { clearDraft, readDraft } from "./draft";

import type { SetupAnswers } from "./create-everything";
import type { SetupDraft } from "./draft";
import type { ComponentProps, ReactNode } from "react";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("./setup-problem", () => ({
  AGREEMENT_CHANGED: "changed",
  SetupProblem: ({ error }: { error: unknown }) => (error ? "problem" : null),
}));

type Props = ComponentProps<typeof DetailsQuestion>;

describe("DetailsQuestion", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onSubmit = vi.fn<(answers: SetupAnswers) => void>();

  const show = (
    draft: Partial<SetupDraft> = {},
    props: Partial<Props> = {},
  ) => {
    act(() =>
      root.render(
        <DetailsQuestion
          draft={{ ...readDraft("u1"), site: "https://acme.sa/", ...draft }}
          headingRef={null}
          isNewBusiness
          hasAcceptedAgreement={false}
          pageLanguage="en"
          phase={null}
          error={null}
          onChange={() => undefined}
          onChangeSite={() => undefined}
          onSubmit={onSubmit}
          {...props}
        />,
      ),
    );
  };
  const box = () => host.querySelector<HTMLElement>('[role="checkbox"]');
  const press = () =>
    act(() => {
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    onSubmit.mockReset();
    clearDraft("u1");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("never ticks the agreement itself, and creates nothing without it", () => {
    expect(CURRENT_AGREEMENT).not.toBeNull();
    show();
    expect(box()?.getAttribute("aria-checked")).toBe("false");
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("agreement.required");
    expect(document.activeElement).toBe(box());
  });

  it("creates once it is ticked, with the name from the address", () => {
    show();
    act(() => box()?.click());
    press();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      businessName: "Acme",
      agreement: "ticked",
      site: "https://acme.sa/",
      agent: { name: "agents.create.start.namePlaceholder", language: "en" },
    });
  });

  it("chooses no kind of business, and starts from the one for any", () => {
    show({}, { hasAcceptedAgreement: true });
    const [group] = host.querySelectorAll('[role="radiogroup"]');
    const kinds = [...(group?.querySelectorAll('[role="radio"]') ?? [])];
    expect(kinds).toHaveLength(6);
    expect(
      kinds.map((kind) => kind.getAttribute("aria-checked")),
    ).not.toContain("true");
    press();
    expect(onSubmit.mock.calls[0]?.[0].agent.template).toBe("general");
  });

  it("starts from the kind that was chosen", () => {
    show({ template: "clinic" }, { hasAcceptedAgreement: true });
    press();
    expect(onSubmit.mock.calls[0]?.[0].agent.template).toBe("clinic");
  });

  it("does nothing on a second press while it is creating", () => {
    show({}, { phase: "workspace", hasAcceptedAgreement: true });
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector("fieldset")?.disabled).toBe(true);
  });

  it("keeps the tick after a failure, so trying again is one press", () => {
    show();
    act(() => box()?.click());
    press();
    show({}, { error: new Error("no answer") });
    expect(host.textContent).toContain("problem");
    expect(box()?.getAttribute("aria-checked")).toBe("true");
    press();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("asks for a name before anything else", () => {
    show({ site: null, businessName: " " });
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe("business-name");
  });

  it("asks only about the agent in a workspace that exists", () => {
    show({ agentName: "Helper" }, { isNewBusiness: false });
    expect(host.querySelector("#business-name")).toBeNull();
    expect(box()).toBeNull();
    press();
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      businessName: null,
      agreement: "accepted",
      agent: { name: "Helper" },
    });
  });
});
