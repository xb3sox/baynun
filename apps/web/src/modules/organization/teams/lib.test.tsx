// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRefreshTeams } from "./lib";

import type { Root } from "react-dom/client";

const asked = vi.hoisted(() => ({ teams: 0, counts: 0 }));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/inbox/lib/api", () => ({
  inbox: {
    key: (organizationId: string) => ["inbox", organizationId],
    queries: {
      teams: (organizationId: string) => ({
        queryKey: ["inbox", organizationId, "teams"],
        queryFn: () => Promise.resolve((asked.teams += 1)),
      }),
    },
  },
}));

function Probe({
  onReady,
}: {
  onReady: (refresh: () => Promise<void>) => void;
}) {
  const refresh = useRefreshTeams("org");
  useEffect(() => onReady(refresh));
  return null;
}

describe("useRefreshTeams", () => {
  const queryClient = new QueryClient();
  let root: Root;
  let refresh: () => Promise<void>;

  beforeEach(async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe
            onReady={(next) => {
              refresh = next;
            }}
          />
        </QueryClientProvider>,
      ),
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
  });

  it("is done with the teams, not with the slow rest of the inbox", async () => {
    const teams = new QueryObserver(queryClient, {
      queryKey: ["inbox", "org", "teams"],
      queryFn: () => Promise.resolve((asked.teams += 1)),
      staleTime: Infinity,
    });
    const counts = new QueryObserver(queryClient, {
      queryKey: ["inbox", "org", "counts"],
      // Never answers after its first value.
      queryFn: () => {
        asked.counts += 1;
        return new Promise<number>(() => undefined);
      },
      initialData: 0,
      staleTime: Infinity,
    });
    const stops = [teams, counts].map((one) => one.subscribe(() => undefined));
    await vi.waitFor(() =>
      expect(teams.getCurrentResult().isSuccess).toBe(true),
    );

    await refresh();

    // Both were asked again, once, and only the teams were waited for.
    expect(asked).toEqual({ teams: 2, counts: 1 });
    stops.forEach((stop) => stop());
  });
});
