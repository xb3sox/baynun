// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { MemberRole, roles } from "@workspace/auth";

import { KnowledgeSourceList } from "./knowledge-source-list";

import type { KnowledgeSource } from "../lib/knowledge-api";

const activeRole = vi.hoisted(() => ({ current: "member" }));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeMember: { role: activeRole.current },
    activeOrganization: { slug: "acme" },
  }),
}));
// The real role table, without the auth client's runtime config.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: {
      checkRolePermission: ({
        permissions,
        role,
      }: {
        permissions: Record<string, string[]>;
        role: keyof typeof roles;
      }) => roles[role].authorize(permissions).success,
    },
  },
}));

const base = {
  totalChunks: 3,
  totalTokens: 100,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  metadata: null,
};

const SOURCES: KnowledgeSource[] = [
  { ...base, id: "f", name: "doc.pdf", type: "file", status: "failed" },
  {
    ...base,
    id: "q",
    name: "FAQ",
    type: "qa",
    status: "ready",
    publishable: true,
  },
  {
    ...base,
    id: "p",
    name: "Returns",
    type: "text",
    status: "ready",
    publishable: true,
    publicSlug: "returns",
    publishedAt: "2026-01-02T00:00:00.000Z",
  },
];

const render = (role: string, sources = SOURCES) => {
  activeRole.current = role;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <KnowledgeSourceList
      sources={sources}
      now={Date.parse("2026-01-01T00:00:00.000Z")}
      retryingIds={new Set()}
      canSchedule={true}
      savingScheduleIds={new Set()}
      onScheduleChange={() => undefined}
      publishingIds={new Set()}
      onPublishChange={() => undefined}
      onRetry={() => undefined}
      onEdit={() => undefined}
      onDelete={() => undefined}
    />,
  );
  const labels = [...host.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );
  return { host, labels };
};

/** A website that was read without trouble. */
const WEBSITE: KnowledgeSource = {
  ...SOURCES[0]!,
  id: "w",
  name: "https://example.com",
  type: "url",
  status: "ready",
};

describe("KnowledgeSourceList actions", () => {
  // Issue #1074: a changed page should not have to wait for the schedule.
  it("offers Refresh now on a healthy website, to roles that may add sources", () => {
    const refresh = "agents.sources.list.refreshNow";
    expect(render(MemberRole.OWNER, [WEBSITE]).labels).toContain(refresh);
    expect(render(MemberRole.MEMBER, [WEBSITE]).labels).not.toContain(refresh);

    // Failed: "Process again" is the one button. Text cannot be read again.
    const failed = render(MemberRole.OWNER, [
      { ...WEBSITE, status: "failed" },
    ]).labels;
    expect(failed).toContain("agents.sources.list.retry");
    expect(failed).not.toContain(refresh);
    expect(
      render(MemberRole.OWNER, [{ ...WEBSITE, type: "text" }]).labels,
    ).not.toContain(refresh);
  });

  it("shows a member the list without Retry, Edit or Delete", () => {
    const { host, labels } = render(MemberRole.MEMBER);
    expect(host.querySelectorAll("li")).toHaveLength(3);
    expect(labels).not.toContain("agents.sources.list.retry");
    expect(labels).not.toContain("agents.sources.list.edit");
    expect(labels).not.toContain("agents.sources.list.delete");
    expect(labels).not.toContain("agents.sources.publish.publish");
    expect(labels).not.toContain("agents.sources.publish.unpublish");
    // Everyone sees what is public, and where.
    expect(
      host.querySelector('a[href="/en/help/acme/returns"]')?.textContent,
    ).toContain("agents.sources.publish.view");
  });

  it.each([MemberRole.ADMIN, MemberRole.OWNER])(
    "shows an %s Retry, Edit and Delete",
    (role) => {
      const { labels } = render(role);
      expect(labels).toContain("agents.sources.list.retry");
      expect(labels).toContain("agents.sources.list.edit");
      expect(
        labels.filter((label) => label === "agents.sources.list.delete"),
      ).toHaveLength(3);
      // The Q&A set can be published; the published article hidden.
      expect(labels).toContain("agents.sources.publish.publish");
      expect(labels).toContain("agents.sources.publish.unpublish");
    },
  );
});
