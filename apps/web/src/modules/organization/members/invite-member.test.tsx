// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole } from "@workspace/auth";

import { InviteMember } from "./invite-member";

import type { Root } from "react-dom/client";

interface Invite {
  email: string;
  role: string;
  organizationId: string;
}

const state = vi.hoisted(() => ({
  role: "admin",
  invite: vi.fn<(invite: Invite) => Promise<unknown>>(),
  toast: vi.fn<(toast: unknown) => void>(),
}));

vi.mock("../lib/use-member-access", () => ({
  useMemberAccess: () => ({
    role: state.role,
    can: () => state.role !== "member",
  }),
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: { invitations: { getAll: () => ({ queryKey: ["invitations"] }) } },
    mutations: { members: { invite: { mutationFn: state.invite } } },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

const button = (label: string) => {
  const found = [...document.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "").includes(label),
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
};
const click = async (label: string) => {
  await act(async () => button(label).click());
  await settle();
};
const emails = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[type="email"]'),
];
const type = (index: number, value: string) =>
  act(async () => {
    const input = emails()[index];
    if (!input) throw new Error(`No address ${index}`);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** Settings → Team → Invite members. */
describe("InviteMember", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.role = "admin";
    state.invite.mockReset().mockResolvedValue({});
    state.toast.mockReset();
    // Desktop: the form opens as a dialog.
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: true,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <InviteMember organizationId="org-1" role={MemberRole.ADMIN} />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  const open = async () => {
    await render();
    await click("members.inviteCta");
  };

  it("is not there for a member", async () => {
    state.role = "member";
    await render();
    expect(host.textContent).toBe("");
  });

  it("sends one invitation after the other and closes", async () => {
    let isBusy = false;
    state.invite.mockImplementation(async () => {
      expect(isBusy).toBe(false);
      isBusy = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      isBusy = false;
      return {};
    });
    await open();
    await click("members.invite.addRow");
    await type(0, "a@example.com");
    await type(1, "b@example.com");
    await click("members.invite.submit");

    expect(state.invite.mock.calls.map(([invite]) => invite)).toEqual([
      { email: "a@example.com", role: "member", organizationId: "org-1" },
      { email: "b@example.com", role: "member", organizationId: "org-1" },
    ]);
    expect(state.toast).toHaveBeenCalledTimes(1);
    expect(emails()).toHaveLength(0);
  });

  it("keeps only the ones that failed, each with its reason", async () => {
    state.invite.mockImplementation(async ({ email }) => {
      if (email === "a@example.com") return {};
      throw Object.assign(new Error("refused"), {
        error: { message: "This person is already a member." },
      });
    });
    await open();
    await click("members.invite.addRow");
    await type(0, "a@example.com");
    await type(1, "b@example.com");
    await click("members.invite.submit");

    expect(emails().map((input) => input.value)).toEqual(["b@example.com"]);
    expect(document.body.textContent).toContain(
      "This person is already a member.",
    );
  });

  it("says what a role may do below its field, once for two people", async () => {
    await open();
    await click("members.invite.addRow");
    const summaries = [
      ...document.querySelectorAll("[id^=invite-role-summary]"),
    ];
    expect(summaries.map((item) => item.textContent)).toEqual([
      "organization:roleSummary.member",
    ]);
    const fields = [
      ...document.querySelectorAll("button[id^=invite-member-role]"),
    ];
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      expect(field.getAttribute("aria-describedby")).toBe(summaries[0]?.id);
    }
    // It belongs to the first person, not to the end of the form.
    expect(
      summaries[0]?.compareDocumentPosition(button("members.invite.addRow")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("sends nothing while an address is wrong", async () => {
    await open();
    await type(0, "not-an-address");
    await click("members.invite.submit");
    expect(state.invite).not.toHaveBeenCalled();
    expect(emails()[0]?.getAttribute("aria-invalid")).toBe("true");
  });

  it("starts over after Cancel", async () => {
    await open();
    await type(0, "a@example.com");
    await click("cancel");
    await click("members.inviteCta");
    expect(emails().map((input) => input.value)).toEqual([""]);
  });
});
