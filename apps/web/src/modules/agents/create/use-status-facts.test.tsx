// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStatusFacts } from "./use-status-facts";

import type { useSiteReading } from "./use-site-reading";
import type { StatusActions } from "./use-status-facts";
import type { Root } from "react-dom/client";

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: () => null }));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "",
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const SITE = "https://shop.test/";
const onRead = vi.fn<StatusActions["onRead"]>();
const onAdd = vi.fn<StatusActions["onAdd"]>();
const onChangeAddress = vi.fn<StatusActions["onChangeAddress"]>();
let host: HTMLElement;
let root: Root;

function Facts({ known }: { known: ReturnType<typeof useSiteReading> }) {
  const actions = { knowledgeHref: "/k", onRead, onAdd, onChangeAddress };
  return useStatusFacts(SITE, known, actions).map((fact) => (
    <section key={fact.id} data-state={fact.state}>
      <h2>{fact.title}</h2>
      <p>{fact.description}</p>
      {fact.actions}
    </section>
  ));
}

describe("a website with nothing stored, after a reload", () => {
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    const known = {
      sources: { data: [], isError: false, refetch: () => undefined },
      reading: { status: "unknown" },
      isReading: false,
      read: () => undefined,
    } as unknown as ReturnType<typeof useSiteReading>;
    await act(async () => root.render(<Facts known={known} />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("says it was not read, not that it is still being checked", () => {
    const fact = host.querySelector("section");
    expect(fact?.dataset.state).toBe("failed");
    expect(fact?.textContent).toContain("agents.create.website.failedTitle");
    expect(fact?.textContent).toContain("agents.create.website.nothingSaved");
  });

  it("offers the three ways on at once", async () => {
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "agents.create.website.retry",
      "setup.try.changeAddress",
      "setup.try.writeBasics",
    ]);
    for (const button of buttons) await act(async () => button.click());
    expect(onRead).toHaveBeenCalledWith(SITE);
    expect(onChangeAddress).toHaveBeenCalledOnce();
    expect(onAdd).toHaveBeenCalledOnce();
  });
});
