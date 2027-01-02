// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { NoAccess } from "./no-access";

const mine = vi.hoisted((): { list: object[] } => ({ list: [] }));

vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useListOrganizations: () => ({
      data: mine.list,
      isPending: false,
      error: null,
      refetch: () => undefined,
    }),
  },
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/user/user-navigation", () => ({
  UserNavigation: () => <button type="button">{"account menu"}</button>,
}));
vi.mock("~/modules/common/layout/dashboard/sidebar/index", () => ({
  SidebarLogo: () => null,
}));
vi.mock("./create-organization", () => ({
  CreateOrganizationModal: ({ render }: { render: React.ReactElement }) =>
    render,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

const user = {
  id: "u1",
  name: "Reem",
  email: "reem@example.com",
  emailVerified: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  banned: false,
  isAnonymous: false,
  twoFactorEnabled: false,
};

const show = (list: object[]) => {
  mine.list = list;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<NoAccess user={user} />);
  return host;
};

describe("a workspace this person is not in", () => {
  it("says so, and leads to their other workspaces", () => {
    const host = show([{ id: "o2", name: "Rose Corner", slug: "rose" }]);
    expect(host.querySelector("h1")?.textContent).toBe("noAccess.title");
    expect(
      [...host.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    ).toEqual(["/dashboard/rose"]);
  });

  it("without another one, offers to create one and sends nobody to setup", () => {
    const host = show([]);
    expect(host.querySelectorAll("a")).toHaveLength(0);
    expect(host.textContent).not.toContain("list.empty");
    expect(
      [...host.querySelectorAll("button")].map((button) => button.textContent),
    ).toEqual(["account menu", "create.cta"]);
  });
});
