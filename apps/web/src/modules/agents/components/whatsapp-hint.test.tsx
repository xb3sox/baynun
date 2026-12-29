// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WhatsAppHint } from "./whatsapp-hint";

import type { Root } from "react-dom/client";

const flag = vi.hoisted(() => ({ isOn: false }));

vi.mock("@workspace/flags", () => ({
  Flag: { WHATSAPP_CONNECT: "whatsapp-connect" },
  isFlagEnabled: () => flag.isOn,
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

/** Issue #1132: going live offers WhatsApp only when it can be connected. */
describe("WhatsAppHint", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    root = createRoot(host);
  });

  afterEach(() => act(() => root.unmount()));

  const render = () =>
    act(() => root.render(<WhatsAppHint channelsHref="/channels" />));

  it("links to channels while WhatsApp can be connected", () => {
    flag.isOn = true;
    render();
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/channels");
  });

  it("shows nothing while it cannot", () => {
    flag.isOn = false;
    render();
    expect(host.textContent).toBe("");
  });
});
