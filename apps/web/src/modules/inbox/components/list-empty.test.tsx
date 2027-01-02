// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { mount, unmountAll } from "../lib/test-dom";
import { ListEmpty } from "./list-empty";

import type { InboxView } from "../lib/state";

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

const show = async (view: InboxView, isFirstUse: boolean) => {
  const { host } = await mount(
    <ListEmpty
      view={view}
      search=""
      isFiltered={false}
      isFirstUse={isFirstUse}
      agentsHref="/agents"
      onClear={() => undefined}
    />,
  );
  return host;
};

afterEach(unmountAll);

describe("ListEmpty", () => {
  it("shows a new workspace the way on, in the whole list", async () => {
    const host = await show("open", true);
    expect(host.querySelector("a")?.getAttribute("href")).toContain("/agents");
  });

  it("leaves the empty list to the pane beside it on a wide screen", async () => {
    const host = await show("open", true);
    expect(host.querySelector(".lg\\:hidden")).not.toBeNull();
    expect(host.textContent?.split("inbox.emptyTitle")).toHaveLength(2);
  });

  it.each([true, false])(
    "says what comes to the other views (new workspace: %s)",
    async (isFirstUse) => {
      const waiting = await show("waiting", isFirstUse);
      expect(waiting.textContent).toContain("inbox.emptyWaitingTitle");
      expect(waiting.textContent).toContain("inbox.empty.waiting");
      expect(waiting.querySelector("a")).toBeNull();
      const mine = await show("mine", isFirstUse);
      expect(mine.textContent).toContain("inbox.empty.mine");
    },
  );
});
