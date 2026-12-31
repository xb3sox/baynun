import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { pathsConfig } from "~/config/paths";

import { setupSteps } from "../lib/setup";
import { SetupCard } from "./setup-card";

import type { SetupData } from "../lib/setup";
import type { T } from "./overview-parts";
import type { MemberRole } from "@workspace/auth";
import type { ReactNode } from "react";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("./setup-visibility", () => ({ SetupHideButton: () => null }));

const setup: SetupData = {
  agentCount: 1,
  agent: { id: "a1", name: "Helper" },
  knowledge: { ready: 1, processing: 0 },
  previewed: true,
  published: false,
  widgetSeenAt: null,
  widgetOrigin: null,
  firstConversationAt: null,
  whatsappConnected: false,
};

const render = (data: Partial<SetupData>, role?: MemberRole) => {
  const all = { ...setup, ...data };
  return renderToStaticMarkup(
    <SetupCard
      t={((key: string) => key) as unknown as T}
      steps={setupSteps(all)}
      setup={all}
      paths={pathsConfig.dashboard.organization("acme")}
      locale="en"
      role={role}
    />,
  );
};

describe("SetupCard", () => {
  it("offers one thing to do, and folds what is done", () => {
    const html = render({});
    expect(html).toContain('href="/setup/acme?step=live&amp;agent=a1"');
    expect(html).toContain("home.setup.live.action");
    expect(html).toContain("home.setup.finished");
    // In the page for people who search it, but folded.
    expect(html).toContain('data-step="create"');
    expect(html).not.toContain("home.setup.knowledge.action");
  });

  it("goes back to the set-up while there is no agent", () => {
    const html = render({
      agentCount: 0,
      agent: null,
      knowledge: { ready: 0, processing: 0 },
      previewed: false,
    });
    expect(html).toContain('<a href="/setup/acme">home.setup.resume</a>');
    expect(html).not.toContain("home.setup.finished");
  });

  it("turns a wheel in place of the number while a source is being read", () => {
    const html = render({ knowledge: { ready: 0, processing: 1 } });
    expect(html).toContain("home.setup.knowledge.processing");
    expect(html.match(/animate-spin/g)).toHaveLength(1);
    expect(render({})).not.toContain("animate-spin");
  });

  it("counts publishing as done once the chat link answers", () => {
    const html = render({ published: true });
    expect(html).toMatch(/data-step="live"[^>]*data-done="true"/);
    expect(html).toContain("home.setup.live.doneLink");
    expect(html).toContain('href="/dashboard/acme/agents/a1/deploy"');
  });

  it("offers nobody a step that is not theirs", () => {
    const admin = render({}, "admin");
    expect(admin).toContain("home.setup.ownerPublishes");
    expect(admin).not.toContain("step=live");
    const member = render({ knowledge: { ready: 0, processing: 0 } }, "member");
    expect(member).toContain("home.setup.askAdmin");
    expect(member).not.toContain("<a ");
  });
});
