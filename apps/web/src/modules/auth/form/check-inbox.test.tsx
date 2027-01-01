// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useResendWait } from "../lib/use-resend-wait";
import { CheckInbox } from "./check-inbox";

const send = vi.hoisted(() => vi.fn<(email: string) => void>());

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      [key, ...Object.values(values ?? {})].join(" "),
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));

const Flow = ({
  canResend = true,
  start = "a@example.com",
  opensMail,
}: {
  canResend?: boolean;
  start?: string;
  opensMail?: boolean;
}) => {
  const wait = useResendWait();
  const [email, setEmail] = useState(start);
  return (
    <>
      <button id="sent" onClick={() => wait.start("A@example.com ")}>
        {"sent"}
      </button>
      <button id="other" onClick={() => setEmail("b@example.com")}>
        {"other"}
      </button>
      <CheckInbox
        title="Check your inbox"
        email={email}
        opensMail={opensMail}
        send={
          canResend
            ? { send, isPending: false, problem: null, wait }
            : undefined
        }
      />
    </>
  );
};

const tick = () =>
  act(() => {
    vi.advanceTimersByTime(1000);
  });

describe("CheckInbox", () => {
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  const click = (id: string) =>
    act(() => host.querySelector<HTMLElement>(id)?.click());
  const group = () => host.querySelector<HTMLElement>("[role=group]");
  const resend = () =>
    host.querySelector<HTMLButtonElement>("[role=group] button");
  const mail = () => host.querySelector<HTMLAnchorElement>("[role=group] a");

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    send.mockClear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it("sends again only after a minute, for the same address", () => {
    act(() => root.render(<Flow />));
    click("#sent");
    // Words, not a button that cannot be pressed.
    expect(resend()).toBeNull();
    expect(group()?.textContent).toContain("inbox.resendIn 60");

    tick();
    expect(group()?.textContent).toContain("inbox.resendIn 59");
    for (let second = 0; second < 58; second++) {
      tick();
    }
    expect(resend()).toBeNull();
    expect(group()?.textContent).toContain("inbox.resendIn 1");
    tick();
    expect(group()?.textContent).not.toContain("inbox.resendIn");
    expect(resend()?.disabled).toBe(false);
    expect(resend()?.textContent).toBe("inbox.resend");
    act(() => resend()?.click());
    expect(send).toHaveBeenCalledExactlyOnceWith("a@example.com");
  });

  it("keeps the focus when the button turns into the wait", () => {
    act(() => root.render(<Flow />));
    act(() => {
      resend()?.focus();
      resend()?.click();
    });
    expect(document.activeElement).toBe(group());
  });

  it("opens the mailbox only when the address says which one", () => {
    act(() => root.render(<Flow />));
    expect(mail()).toBeNull();
    act(() => root.render(<Flow key="known" start="sara@gmail.com" />));
    expect(mail()?.textContent).toBe("inbox.open Gmail");
    expect(mail()?.getAttribute("href")).toBe("https://mail.google.com/mail/");
    expect(mail()?.target).toBe("_blank");
    expect(mail()?.rel).toContain("noopener");
    // The code is typed here: no button that leads away from its field.
    act(() =>
      root.render(<Flow key="code" start="sara@gmail.com" opensMail={false} />),
    );
    expect(mail()).toBeNull();
  });

  it("does not make a corrected address wait", () => {
    act(() => root.render(<Flow />));
    click("#sent");
    click("#other");
    expect(resend()?.disabled).toBe(false);
  });

  it("offers no resend when it would tell who is invited", () => {
    act(() => root.render(<Flow canResend={false} />));
    expect(resend()).toBeNull();
    expect(group()?.textContent).not.toContain("inbox.");
  });

  it("takes the focus from the form that was here", () => {
    act(() => root.render(<Flow />));
    expect(document.activeElement?.getAttribute("role")).toBe("group");
  });
});
