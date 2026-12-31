// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvitationStatus, MemberRole } from "@workspace/auth";

import { InvitationsDataTable } from "../invitations/data-table/invitations-data-table";
import { firstMembers, pendingInvitations } from "../lib/team-lists";
import { MembersDataTable } from "./data-table/members-data-table";

import type { MemberAccess } from "../lib/use-member-access";
import type { Root } from "react-dom/client";

interface ListParams {
  q?: string | string[];
  status?: string | string[];
  page?: string;
  perPage?: string;
}

const server = vi.hoisted(() => ({
  members: 0,
  pending: 0,
  cancelled: 0,
  /** Holds every answer until the test lets it go. */
  gate: Promise.resolve(),
  isDown: false,
  /** One page of `total` rows. */
  answer: <T,>(
    total: number,
    row: (n: number) => T,
    { page = "1", perPage = "10" }: { page?: string; perPage?: string },
  ) => ({
    total,
    data: Array.from({ length: total }, (_, n) => row(n)).slice(
      (Number(page) - 1) * Number(perPage),
      Number(page) * Number(perPage),
    ),
  }),
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { id: "user-0" } } }),
    useListOrganizations: () => ({ refetch: async () => undefined }),
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({}),
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      canLeave: () => ({
        queryKey: ["can-leave"],
        queryFn: async () => ({ allowed: false }),
      }),
      members: {
        getAll: (params: ListParams) => ({
          queryKey: ["members", params],
          staleTime: Infinity,
          retry: false,
          queryFn: async () => {
            await server.gate;
            if (server.isDown) throw new Error("down");
            const names = Array.from(
              { length: server.members },
              (_, n) => `Person ${n + 1}`,
            ).filter((name) => name.includes(String(params.q ?? "")));
            return server.answer(
              names.length,
              (n) => ({
                id: `member-${n}`,
                organizationId: "org-1",
                role: "member",
                createdAt: new Date(),
                userId: `user-${n}`,
                user: {
                  id: `user-${n}`,
                  name: names[n],
                  email: "person@example.com",
                },
              }),
              params,
            );
          },
        }),
      },
      invitations: {
        getAll: (params: ListParams) => ({
          queryKey: ["invitations", params],
          staleTime: Infinity,
          queryFn: async () => {
            await server.gate;
            return server.answer(
              server.pending + (params.status ? 0 : server.cancelled),
              (n) => ({
                id: `invitation-${n}`,
                organizationId: "org-1",
                email: `guest${n}@example.com`,
                role: MemberRole.MEMBER,
                status:
                  n < server.pending
                    ? InvitationStatus.PENDING
                    : InvitationStatus.CANCELED,
                inviterId: "user-0",
                expiresAt: new Date(),
                createdAt: new Date(),
              }),
              params,
            );
          },
        }),
      },
    },
    mutations: {
      leave: {},
      members: {
        updateRole: {},
        remove: {
          mutationFn: async () => {
            server.members -= 1;
          },
        },
      },
      invitations: {
        resend: {},
        cancel: {
          mutationFn: async () => {
            server.pending -= 1;
          },
        },
      },
    },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const access: MemberAccess = {
  organizationName: "Acme",
  role: MemberRole.OWNER,
  isLoading: false,
  can: () => true,
};

/** As the tabs show them: the server's number until the list has its own. */
function Members({ counted }: { counted?: number }) {
  const { data } = useQuery(firstMembers("org-1"));
  return (
    <MembersDataTable
      organizationId="org-1"
      access={access}
      total={data?.total ?? counted}
    />
  );
}

function Invitations({ counted }: { counted?: number }) {
  const { data } = useQuery(pendingInvitations("org-1"));
  return (
    <InvitationsDataTable
      organizationId="org-1"
      access={access}
      total={data?.total ?? counted}
    />
  );
}

/** In short steps: React shows nothing new until a step is over. */
const until = async (isThere: () => boolean) => {
  for (let step = 0; step < 60 && !isThere(); step++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }
  expect(isThere()).toBe(true);
};

const isListFocused = () =>
  document.activeElement?.getAttribute("role") === "tabpanel";

/** Settings → Team: what the lists show between two answers. */
describe("the lists of members and invitations", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    server.gate = Promise.resolve();
    server.isDown = false;
    server.pending = 0;
    server.cancelled = 0;
    client = new QueryClient();
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: false,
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

  const open = (list: React.ReactNode) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>{list}</QueryClientProvider>,
      ),
    );
  const render = async (list: React.ReactNode) => {
    await open(list);
    await until(() => !isLoading());
  };
  const search = () => host.querySelector("input");
  const type = (value: string, field?: HTMLInputElement | null) =>
    act(async () => {
      const input = field ?? search();
      if (!input) throw new Error("No field");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const click = (label: string) =>
    act(async () => {
      const found = [...host.querySelectorAll("button")].find((item) =>
        item.textContent?.includes(label),
      );
      if (!found) throw new Error(`No button "${label}"`);
      found.click();
    });
  /** The server is silent until the returned function is called. */
  const holdAnswers = () => {
    let release: (() => void) | undefined;
    server.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => release?.();
  };
  const isLoading = () => !!host.querySelector('[role="status"] [aria-hidden]');
  /** Without the one that stands for the column names. */
  const loadingRows = () =>
    host.querySelectorAll('[role="status"] li:not(:first-child)').length;
  const rows = () => host.querySelectorAll("tbody tr").length;
  const says = (words: string) => host.textContent.includes(words);

  it.each([
    { people: 13, shown: 10, hasSearch: true },
    { people: 3, shown: 3, hasSearch: false },
  ])(
    "loads $people members in the shape that follows",
    async ({ people, shown, hasSearch }) => {
      server.members = people;
      const release = holdAnswers();
      await open(<Members counted={people} />);
      const field = search();
      expect(!!field).toBe(hasSearch);
      expect(loadingRows()).toBe(shown);

      release();
      await until(() => rows() === shown);
      expect(search()).toBe(field);
      expect(isLoading()).toBe(false);
    },
  );

  it("keeps the search in place while it is cleared", async () => {
    server.members = 13;
    await render(<Members />);
    const field = search();

    await type("Person 13");
    await until(() => rows() === 1);

    await type("");
    expect(search()).toBe(field);
    await until(() => rows() === 10);
    expect(search()).toBe(field);
  });

  it("loads the members again after a search without a hit", async () => {
    server.members = 13;
    await render(<Members />);

    await type("nobody");
    await until(() => says("organization:members.noMatch"));

    await click("dashboard:records.clearFilters");
    expect(isLoading()).toBe(true);
    expect(says("noResults")).toBe(false);
    await until(() => rows() === 10);
    expect(isLoading()).toBe(false);
  });

  it("keeps a failed load in its place while it tries again", async () => {
    server.members = 9;
    server.isDown = true;
    await render(<Members />);
    await until(() => says("organization:members.loadError"));

    const release = holdAnswers();
    server.isDown = false;
    await click("dashboard:records.retry");
    expect(says("organization:members.loadError")).toBe(true);
    expect(host.querySelector("button")?.ariaDisabled).toBe("true");

    release();
    await until(() => rows() === 9);
    expect(says("organization:members.loadError")).toBe(false);
  });

  it.each([
    { name: "members", list: <Members />, rowsOf: "members" as const },
    { name: "invitations", list: <Invitations />, rowsOf: "pending" as const },
  ])(
    "goes back a page when the last of the $name on it is gone",
    async ({ list, rowsOf }) => {
      server[rowsOf] = 11;
      await render(list);
      await act(async () =>
        host.querySelector<HTMLElement>('[aria-label="next"]')?.click(),
      );
      await until(() => rows() === 1);

      server[rowsOf] = 10;
      await act(async () => client.invalidateQueries());
      await until(() => rows() === 10);
      expect(isLoading()).toBe(false);
    },
  );

  /** Opens the "..." of the last row and chooses what the words name. */
  const choose = async (words: string) => {
    const menus = host.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]');
    const menu = [...menus].at(-1);
    await act(async () => {
      menu?.focus();
      menu?.click();
    });
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent.includes(words))
        ?.click(),
    );
  };
  it("keeps the focus with the list when the last invitation goes", async () => {
    server.pending = 1;
    await render(
      <div role="tabpanel" tabIndex={0}>
        <Invitations />
      </div>,
    );
    await choose("invitations.cancel.cta");

    await until(isListFocused);
    expect(says("organization:invitations.empty")).toBe(true);
  });

  it("keeps the focus with the list when the last member is removed", async () => {
    server.members = 2;
    await render(
      <div role="tabpanel" tabIndex={0}>
        <Members />
      </div>,
    );
    await choose("members.remove.cta");
    await type(
      "person@example.com",
      document.querySelector<HTMLInputElement>("form input"),
    );
    await act(async () => document.querySelector("form")?.requestSubmit());

    await until(() => rows() === 1);
    await until(isListFocused);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("has no search for a small team", async () => {
    server.members = 9;
    await render(<Members />);

    expect(rows()).toBe(9);
    expect(search()).toBeNull();
  });

  it("does not say that nobody was invited while the others load", async () => {
    server.cancelled = 4;
    await render(<Invitations />);
    expect(says("organization:invitations.empty")).toBe(true);
    expect(search()).toBeNull();

    await click("organization:invitations.showAll");
    expect(isLoading()).toBe(true);
    expect(says("organization:invitations.empty")).toBe(false);
    expect(search()).not.toBeNull();
    await until(() => rows() === 4);
  });

  it("says at once that nobody is invited when the server counted none", async () => {
    server.gate = new Promise(() => undefined);
    await open(<Invitations counted={0} />);

    expect(says("organization:invitations.empty")).toBe(true);
    expect(isLoading()).toBe(false);
  });

  it("says that nobody was invited when that is so", async () => {
    server.cancelled = 0;
    await render(<Invitations />);

    expect(says("organization:invitations.empty")).toBe(true);
    expect(says("organization:invitations.showAll")).toBe(false);
    expect(isLoading()).toBe(false);
  });
});
