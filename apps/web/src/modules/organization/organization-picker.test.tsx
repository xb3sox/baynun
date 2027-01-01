import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { pathsConfig } from "~/config/paths";

import { OrganizationPicker } from "./organization-picker";

import type { ReactNode } from "react";

const { list } = vi.hoisted(() => ({
  list: {
    current: [] as { id: string; name: string; slug: string; logo: null }[],
  },
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useListOrganizations: () => ({ data: list.current, isPending: false }),
  },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("./create-organization", () => ({
  CreateOrganizationModal: () => null,
}));

const workspace = (name: string, slug: string) => ({
  id: slug,
  name,
  slug,
  logo: null,
});

describe("OrganizationPicker", () => {
  beforeEach(() => {
    list.current = [];
  });

  it("shows a name alone while no other workspace has it", () => {
    list.current = [
      workspace("Rose Corner", "rose-corner-1"),
      workspace("ركن الورد", "rukn-2"),
    ];
    const html = renderToStaticMarkup(<OrganizationPicker />);
    expect(html).toContain("Rose Corner");
    expect(html).not.toContain(">rose-corner-1<");
    expect(html).not.toContain(">rukn-2<");
    expect(html).toContain(
      `href="${pathsConfig.dashboard.organization("rukn-2").index}"`,
    );
  });

  it.each([
    ["Rosecorner", "Rose Corner"],
    ["Rose-Corner", "rose corner"],
    ["ركن الورد", "ركن الوَرد"],
  ])("tells %s and %s apart by their address", (one, other) => {
    list.current = [
      workspace(one, "first"),
      workspace(other, "second"),
      workspace("Rose Corner Gifts", "gifts"),
    ];
    const html = renderToStaticMarkup(<OrganizationPicker />);
    expect(html).toContain(">first<");
    expect(html).toContain(">second<");
    expect(html).not.toContain(">gifts<");
  });

  it("tells two of one name apart by their address", () => {
    list.current = [
      workspace("Rose Corner", "rose-corner-1"),
      workspace("rose corner ", "rose-corner-2"),
      workspace("Third", "third"),
    ];
    const html = renderToStaticMarkup(<OrganizationPicker />);
    expect(html).toContain(">rose-corner-1<");
    expect(html).toContain(">rose-corner-2<");
    expect(html).not.toContain(">third<");
  });
});
