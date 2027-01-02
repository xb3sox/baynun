// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** Every refusal opens its page anew, so the modules start anew as well. */
const openPage = async () => {
  vi.resetModules();
  const { RefusedTitle } = await import("./refused-title");
  const host = document.createElement("div");
  host.innerHTML = renderToString(<RefusedTitle />);
  await act(async () => {
    hydrateRoot(host, <RefusedTitle />);
    await Promise.resolve();
  });
  return host;
};
const keep = async (email: string) =>
  (await import("./lib/refused-email")).keepRefusedEmail(email);

describe("RefusedTitle", () => {
  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    sessionStorage.clear();
  });

  it("names the address that was refused, once", async () => {
    await keep("sara@exmaple.com");
    expect((await openPage()).querySelector("bdi")?.textContent).toBe(
      "sara@exmaple.com",
    );
    // The next refusal may be a provider's: it knows no address.
    const next = await openPage();
    expect(next.querySelector("bdi")).toBeNull();
    expect(next.textContent).toBe("register.inviteOnly.refusedTitle");
  });

  it("shows nothing that is not an address", async () => {
    await keep("<img src=x>");
    expect((await openPage()).textContent).toBe(
      "register.inviteOnly.refusedTitle",
    );
  });
});
