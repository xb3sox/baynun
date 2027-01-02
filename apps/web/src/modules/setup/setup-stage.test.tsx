import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SetupStage } from "./setup-stage";

import type { AgentPreviewProps } from "./setup-stage";

vi.mock("~/config/app", () => ({ appConfig: { url: "https://baynun.test" } }));

const show = (preview: Partial<AgentPreviewProps>) =>
  renderToStaticMarkup(
    <SetupStage
      preview={{
        address: "",
        agentName: "Customer support",
        language: "en",
        questions: ["Where are you located?"],
        ...preview,
      }}
    >
      <hr />
    </SetupStage>,
  );

describe("the picture beside the set-up questions", () => {
  it("puts the shop's name on the page once the address is complete", () => {
    expect(show({ address: "rose-corner" })).not.toContain("Rose Corner");
    expect(show({ address: "rose-corner.sa" })).toContain("Rose Corner");
    expect(show({ address: "https://rose-corner.sa/about" })).toContain(
      "Rose Corner",
    );
  });

  it("prefers the name the person wrote", () => {
    const html = show({ address: "rose-corner.sa", businessName: "ركن الورد" });
    expect(html).toContain("ركن الورد");
    expect(html).not.toContain("Rose Corner");
  });

  it("survives anything typed in the address field", () => {
    for (const address of ["https://", "a b.sa", "..", "%.sa", "xn--.sa"]) {
      expect(() => show({ address })).not.toThrow();
    }
  });

  it("shows the chat link when there is no website", () => {
    const html = show({ address: null, businessName: "Rose Corner" });
    expect(html).toContain("baynun.test/chat");
    expect(html).toContain("Where are you located?");
  });

  it("has the colour customers get until the business picks one", () => {
    expect(show({ address: "rose-corner.sa" })).toContain(
      "[--primary:#2b2788]",
    );
  });

  it("says nothing to a screen reader, and offers nothing to press", () => {
    const html = show({ address: "rose-corner.sa" });
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toMatch(/<(button|input|a|textarea)\b/);
  });
});
