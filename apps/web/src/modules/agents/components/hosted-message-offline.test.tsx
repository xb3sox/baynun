// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { HostedMessage } from "./hosted-message";

vi.mock("./chat-message", () => {
  throw new Error("Failed to load chunk");
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  document.body.innerHTML = "";
});

it("shows a formatted answer as plain text when its formatter cannot load", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <HostedMessage
        text={"**Hours**\n- Open daily"}
        isUser={false}
        isHuman={false}
      />,
    );
    await vi.dynamicImportSettled();
  });
  expect(host.textContent).toContain("Hours");
  expect(host.textContent).toContain("Open daily");
  expect(host.textContent).not.toContain("**");
  act(() => root.unmount());
});
