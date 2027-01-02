// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inbox } from "~/modules/inbox/lib/api";

import { TeamSheet } from "./team-sheet";

import type { Root } from "react-dom/client";

interface Move {
  userId: string;
}

const server = vi.hoisted(() => ({
  memberIds: [] as string[],
  /** Every save the server got, in order. */
  got: [] as string[],
  /** Lets the oldest save through, or refuses it. */
  waiting: [] as ((refusal?: { error: { message: string } }) => void)[],
}));

vi.mock("~/modules/inbox/lib/api", () => ({
  inbox: {
    key: () => ["inbox"],
    queries: {
      teams: () => ({
        queryKey: ["inbox", "teams"],
        queryFn: async () => ({
          teams: [
            { id: "team-1", name: "Sales", memberIds: [...server.memberIds] },
          ],
          staff: ["Sara", "Omar"].map((name) => ({
            userId: name.toLowerCase(),
            role: "member",
            name,
            email: `${name.toLowerCase()}@example.com`,
            image: null,
            online: true,
            openConversations: 0,
            maxOpenConversations: null,
          })),
          agents: [],
        }),
      }),
    },
  },
}));
vi.mock("~/modules/organization/lib/api", () => {
  const save =
    (name: string, apply: (userId: string) => void) =>
    ({ userId }: Move) => {
      server.got.push(`${name} ${userId}`);
      return new Promise<void>((resolve, reject) => {
        server.waiting.push((refusal) => {
          if (refusal) return reject(refusal);
          apply(userId);
          resolve();
        });
      });
    };
  return {
    organization: {
      mutations: {
        teams: {
          update: { mutationFn: () => Promise.resolve() },
          remove: { mutationFn: () => Promise.resolve() },
          addMember: {
            mutationFn: save("add", (id) => server.memberIds.push(id)),
          },
          removeMember: {
            mutationFn: save("remove", (id) => {
              server.memberIds = server.memberIds.filter((one) => one !== id);
            }),
          },
        },
      },
    },
  };
});
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
// The shared picker has its own tests; here only what it hands over counts.
vi.mock("@workspace/ui-web/combobox", () => ({
  ComboboxSelect: ({
    options,
    onChange,
  }: {
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} type="button" onClick={() => onChange(value)}>
        {`Pick ${label}`}
      </button>
    )),
}));

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

/** The people the sheet shows. */
const people = () =>
  [...document.querySelectorAll('[role="dialog"] li bdi')].map(
    (one) => one.textContent,
  );
const click = async (label: string) => {
  const found = [...document.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "").includes(label),
  );
  if (!found) throw new Error(`No button "${label}"`);
  await act(async () => found.click());
  await settle();
};
const answer = async (refusal?: { error: { message: string } }) => {
  await act(async () => server.waiting.shift()?.(refusal));
  await settle();
};

function Page() {
  const { data } = useQuery(inbox.queries.teams("org-1"));
  if (!data) return null;
  return (
    <TeamSheet
      organizationId="org-1"
      team={data.teams[0]}
      staff={data.staff}
      canManage
      onClose={() => undefined}
      finalFocus={() => null}
    />
  );
}

/** Settings → Team → Teams → one team: its people. */
describe("TeamSheet", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    server.memberIds = [];
    server.got = [];
    server.waiting = [];
    // Desktop: windows open as dialogs.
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
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Page />
        </QueryClientProvider>,
      ),
    );
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("keeps the last wish for a person, one save after the other", async () => {
    await click("Pick Sara");
    expect(people()).toEqual(["Sara"]);

    await click('teams.removeMember {"name"');
    expect(people()).toEqual([]);
    // The second save waits, so it can not overtake the first.
    expect(server.got).toEqual(["add sara"]);

    await answer();
    expect(people()).toEqual([]);
    expect(server.got).toEqual(["add sara", "remove sara"]);

    await answer();
    expect(people()).toEqual([]);
    expect(server.memberIds).toEqual([]);
  });

  it("puts a person back when the change is refused, and says why", async () => {
    await click("Pick Omar");
    await answer();
    expect(people()).toEqual(["Omar"]);

    await click('teams.removeMember {"name"');
    expect(people()).toEqual([]);
    await answer({ error: { message: "Not now." } });

    expect(people()).toEqual(["Omar"]);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Not now.",
    );
  });
});
