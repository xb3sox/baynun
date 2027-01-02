// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { EmailField } from "./email-field";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const field = (isInvited: boolean) => {
  document.body.innerHTML = renderToStaticMarkup(
    <EmailField
      id="email"
      value="a@b.co"
      isInvalid={false}
      isInvited={isInvited}
      onChange={() => undefined}
    />,
  );
  return document.querySelector("input");
};

describe("EmailField", () => {
  it("looks fixed when the invitation fixes it, and stays reachable", () => {
    const fixed = field(true);
    expect(fixed?.readOnly).toBe(true);
    expect(fixed?.disabled).toBe(false);
    const classes = fixed?.className.split(" ");
    expect(classes).toContain("bg-secondary");
    expect(classes).not.toContain("bg-card");

    const open = field(false);
    expect(open?.readOnly).toBe(false);
    expect(open?.className.split(" ")).toContain("bg-card");
  });
});
