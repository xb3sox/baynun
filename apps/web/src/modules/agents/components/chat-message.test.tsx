// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ChatMessage, ChatReplyAnnouncer } from "./chat-message";

import type { Root } from "react-dom/client";

const FIXTURE =
  "مرحبا Sara، طلب iPhone 15 Pro رقم ORD-1042 جاهز. اتصل على +966 50 123 4567 أو زر https://baynun.sa/track";

const renderStatic = (node: React.ReactNode) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(node);
  return host;
};

describe("ChatMessage", () => {
  it.each([
    ["plain", false],
    ["markdown", true],
  ])(
    "resolves direction from the text and isolates tokens (%s)",
    (_mode, markdown) => {
      const host = renderStatic(
        <ChatMessage text={FIXTURE} markdown={markdown} />,
      );
      const content = host.querySelector("[data-slot=bubble-content]");
      expect(content?.getAttribute("dir")).toBe("auto");
      expect(content?.textContent).toBe(FIXTURE);
      const isolated = [...host.querySelectorAll("bdi, a")].map(
        (el) => el.textContent,
      );
      expect(isolated).toEqual([
        "ORD-1042",
        "+966 50 123 4567",
        "https://baynun.sa/track",
      ]);
    },
  );

  it("puts AI replies on the ai surface with a mirrored tail", () => {
    const host = renderStatic(
      <ChatMessage text="hi" variant="ai" align="start" markdown />,
    );
    const bubble = host.querySelector("[data-slot=bubble]");
    expect(bubble?.getAttribute("data-align")).toBe("start");
    expect(bubble?.className).toContain("*:data-[slot=bubble-content]:bg-ai");
    const content = host.querySelector("[data-slot=bubble-content]");
    expect(content?.className).toContain(
      "group-data-[align=start]/bubble:bubble-corner-start",
    );
    expect(content?.className).not.toMatch(/rounded-(bl|br|tl|tr)/);
  });
});

describe("ChatReplyAnnouncer", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div");
    root = createRoot(host);
  });

  afterEach(() => act(() => root.unmount()));

  const render = (
    reply: { id: string; text: string } | undefined,
    isStreaming: boolean,
    hasError = false,
  ) =>
    act(() =>
      root.render(
        <ChatReplyAnnouncer
          reply={reply}
          isStreaming={isStreaming}
          hasError={hasError}
        />,
      ),
    );
  const region = () => host.querySelector("[aria-live=polite]");

  it("announces a streamed reply once, on completion", () => {
    render(undefined, false);
    expect(region()?.textContent).toBe("");

    render(undefined, true);
    render({ id: "a1", text: "مرحبا" }, true);
    render({ id: "a1", text: "مرحبا **Sara**" }, true);
    expect(region()?.textContent).toBe("");

    render({ id: "a1", text: "مرحبا **Sara**، طلبك جاهز" }, false);
    expect(region()?.textContent).toBe("مرحبا Sara، طلبك جاهز");
    expect(region()?.getAttribute("aria-atomic")).toBe("true");
  });

  it("stays quiet for a restored conversation", () => {
    render({ id: "old", text: "old reply" }, false);
    expect(region()?.textContent).toBe("");
  });

  it("re-announces a new reply with the same text", () => {
    const handoff = "A teammate will reply soon.";
    render({ id: "old", text: handoff }, false);
    render({ id: "old", text: handoff }, true);
    render({ id: "h1", text: handoff }, false);
    const first = region()?.firstElementChild;
    expect(first?.textContent).toBe(handoff);

    render({ id: "h1", text: handoff }, true);
    render({ id: "h2", text: handoff }, false);
    const second = region()?.firstElementChild;
    expect(second?.textContent).toBe(handoff);
    expect(second).not.toBe(first);
  });

  it("does not read out an old reply when the turn fails", () => {
    render({ id: "old", text: "old reply" }, false);
    render({ id: "old", text: "old reply" }, true);
    render({ id: "old", text: "old reply" }, false, true);
    expect(region()?.textContent).toBe("");
  });

  it("does not read out a partial reply when the turn fails", () => {
    render(undefined, true);
    render({ id: "a1", text: "half" }, false, true);
    expect(region()?.textContent).toBe("");
  });
});
