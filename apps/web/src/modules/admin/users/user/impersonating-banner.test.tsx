import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ImpersonatingBanner } from "./impersonating-banner";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace: vi.fn<() => void>() }),
}));

vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: { id: "u_1", email: "sara@example.com" },
        session: { impersonatedBy: "u_admin" },
      },
    }),
  },
}));

const markup = renderToStaticMarkup(
  <QueryClientProvider client={new QueryClient()}>
    <ImpersonatingBanner />
  </QueryClientProvider>,
);
const button = (/<button[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? "").split(
  " ",
);

describe("impersonation banner", () => {
  it("takes the button's word from the translations", () => {
    expect(markup).toContain("impersonatingEnd</button>");
  });

  it("draws the way out as the paper button on indigo", () => {
    expect(button).toContain("bg-background");
    expect(button).not.toContain("bg-transparent");
  });

  it("is taller than the 44 px button on phones", () => {
    expect(button).toContain("max-md:min-h-11");
    expect(markup).toContain("h-(--banner-height,3rem)");
  });
});
