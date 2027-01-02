// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Locale } from "@workspace/i18n";

import { LeaveGuard } from "~/modules/common/forms/leave-guard";

import { setLocaleCookie } from "./actions";
import { useLocaleSwitch } from "./controls";

const { push, changeLanguage } = vi.hoisted(() => ({
  push: vi.fn<(href: string) => void>(),
  changeLanguage: vi.fn<(language: string) => Promise<void>>(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/en/dashboard/acme/agents/a1",
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push, refresh: () => undefined }),
}));
vi.mock("./actions", () => ({
  setLocaleCookie: vi.fn<(locale: string) => Promise<void>>(),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", changeLanguage },
  }),
}));

function Page({ isDirty }: { isDirty: boolean }) {
  const switchLocale = useLocaleSwitch();
  return (
    <>
      <button type="button" onClick={() => switchLocale(Locale.AR)}>
        {"switch"}
      </button>
      <LeaveGuard isDirty={isDirty} />
    </>
  );
}

let root: ReturnType<typeof createRoot>;
const show = (isDirty: boolean) =>
  act(async () => root.render(<Page isDirty={isDirty} />));
const find = (name: string) =>
  [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name,
  );
const press = (name: string) => act(async () => find(name)?.click());

describe("switching the language", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    for (const mock of [push, changeLanguage, vi.mocked(setLocaleCookie)]) {
      mock.mockReset();
    }
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("goes at once when nothing is unsaved", async () => {
    await show(false);
    await press("switch");
    expect(push).toHaveBeenCalledWith("/ar/dashboard/acme/agents/a1");
    expect(changeLanguage).toHaveBeenCalledWith("ar");
    expect(find("ui.leave")).toBeUndefined();
  });

  it("asks first when changes are unsaved, and stays on request", async () => {
    await show(true);
    await press("switch");
    expect(find("ui.leave")).toBeDefined();
    await press("ui.keepEditing");
    // Nothing moved: not the page, not the saved choice, not the words.
    expect(setLocaleCookie).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it("switches once they choose to leave", async () => {
    await show(true);
    await press("switch");
    expect(push).not.toHaveBeenCalled();
    await press("ui.leave");
    expect(setLocaleCookie).toHaveBeenCalledWith("ar");
    expect(push).toHaveBeenCalledWith("/ar/dashboard/acme/agents/a1");
    expect(changeLanguage).toHaveBeenCalledWith("ar");
  });

  it("no longer asks once the changes are saved", async () => {
    await show(true);
    await show(false);
    await press("switch");
    expect(push).toHaveBeenCalledTimes(1);
  });
});
