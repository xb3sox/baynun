import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import { RegisterCta } from "./auth-links";

const query = vi.hoisted(() => ({ value: "" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query.value),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: React.ComponentProps<"a">) => (
    <a href={href}>{children}</a>
  ),
}));

const CREATE = "auth:login.createAccount";
const REQUEST = "marketing:landing.final.cta";

beforeEach(() => {
  query.value = "";
});

it("names what the link opens", () => {
  expect(renderToStaticMarkup(<RegisterCta />)).toContain(CREATE);
  expect(renderToStaticMarkup(<RegisterCta isInviteOnly />)).toContain(REQUEST);
});

it.each(["invitationId=inv_1", "email=a%40shop.test", "invited=1"])(
  "offers an account to somebody invited: %s",
  (search) => {
    query.value = search;
    const html = renderToStaticMarkup(<RegisterCta isInviteOnly />);
    expect(html).toContain(CREATE);
    expect(html).not.toContain(REQUEST);
  },
);
