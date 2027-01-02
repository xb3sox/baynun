// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inbox } from "../lib/api";
import { mount, unmountAll } from "../lib/test-dom";
import { InboxIdle } from "./inbox-idle";

vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: () => undefined, prefetch: () => undefined }),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const ORG = "org-1";

const show = (
  counts: { open: number; waiting: number; closed: number },
  rows: { id: string; status: string; waitingSince: string | null }[] = [],
) => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData([...inbox.queries.counts(ORG).queryKey], { counts });
  client.setQueryData(
    [
      ...inbox.queries.conversations({
        organizationId: ORG,
        view: "waiting",
        search: "",
      }).queryKey,
    ],
    {
      pages: [
        {
          conversations: rows.map((row) => ({
            ...row,
            lastMessageAt: "2026-12-01T12:00:00.000Z",
          })),
          nextCursor: null,
        },
      ],
      pageParams: [undefined],
    },
  );
  return mount(
    <QueryClientProvider client={client}>
      <InboxIdle
        organizationId={ORG}
        hrefOf={(id) => `/inbox/${id}`}
        agentsHref="/agents"
      />
    </QueryClientProvider>,
  );
};

describe("the inbox with no conversation open", () => {
  afterEach(unmountAll);

  it("opens the customer who has waited longest", async () => {
    const { host } = await show({ open: 3, waiting: 2, closed: 0 }, [
      {
        id: "new",
        status: "waiting",
        waitingSince: "2026-12-01T11:00:00.000Z",
      },
      {
        id: "old",
        status: "waiting",
        waitingSince: "2026-12-01T09:00:00.000Z",
      },
      { id: "taken", status: "human_handling", waitingSince: null },
    ]);
    const link = host.querySelector("a");
    expect(link?.textContent).toBe("inbox.idle.openLongest");
    expect(link?.getAttribute("href")).toBe("/en/inbox/old");
  });

  it("asks for a choice when nobody waits", async () => {
    const { host } = await show({ open: 3, waiting: 0, closed: 0 });
    expect(host.textContent).toContain("inbox.selectTitle");
    expect(host.querySelector("a")).toBeNull();
  });

  it("points to the agents before the first conversation", async () => {
    const { host } = await show({ open: 0, waiting: 0, closed: 0 });
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/en/agents");
  });
});
