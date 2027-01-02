// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { clearDraft, readDraft, saveDraft } from "./draft";
import { FirstRun } from "./first-run";

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

vi.mock("next/navigation", () => ({
  usePathname: () => "/en/setup",
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace: () => undefined }),
}));
vi.mock("./use-create-everything", () => ({
  useCreateEverything: () => ({ phase: null, error: null, workspace: null }),
}));
vi.mock("./details-question", () => ({ DetailsQuestion: () => null }));
vi.mock("./setup-frame", () => ({
  SetupFrame: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./setup-stage", () => ({
  SetupStage: ({
    preview,
    children,
  }: {
    preview: { address: string | null };
    children: ReactNode;
  }) => (
    <>
      <output>{preview.address}</output>
      {children}
    </>
  ),
}));

const USER = { id: "u1", name: "Noura", email: "noura@shop.test" };
const SHOP = "https://shop.test";
let host: HTMLElement;
let root: Root;

const open = async (
  knownSite?: string | null,
  workspace: { id: string; slug: string; name: string } | null = null,
) => {
  await act(async () =>
    root.render(
      <FirstRun
        user={USER}
        workspace={workspace}
        hasAcceptedAgreement={false}
        knownSite={knownSite}
      />,
    ),
  );
  return host.querySelector("input")!;
};

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearDraft(USER.id);
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("starts with the shop link the person gave before", async () => {
  expect((await open(SHOP)).value).toBe(SHOP);
  expect(host.querySelector("output")?.textContent).toBe(SHOP);

  await act(async () =>
    host.querySelector<HTMLButtonElement>('[type="submit"]')!.click(),
  );
  expect(readDraft(USER.id).address).toBe(SHOP);
});

it.each([
  ["another address", { address: "new.test", site: "https://new.test/" }],
  ["no website", { address: "", site: null }],
])("keeps the person's own answer: %s", async (_, answer) => {
  saveDraft(USER.id, answer);
  expect((await open(SHOP)).value).toBe(answer.address);
});

it("starts empty when nothing is known", async () => {
  expect((await open(null)).value).toBe("");
});

it("tells only a person without a workspace how to join a team", async () => {
  await open();
  expect(host.textContent).toContain("setup.site.joinTeam");
  await open(null, { id: "w1", slug: "shop", name: "Shop" });
  expect(host.textContent).not.toContain("setup.site.joinTeam");
});
