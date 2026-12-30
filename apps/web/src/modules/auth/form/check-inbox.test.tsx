// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useResendWait } from "../lib/use-resend-wait";
import { CheckInbox } from "./check-inbox";

const send = vi.hoisted(() => vi.fn<(email: string) => void>());

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { seconds?: number }) =>
      values?.seconds ? `${key} ${values.seconds}` : key,
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));

const Flow = ({ canResend = true }: { canResend?: boolean }) => {
  const wait = useResendWait();
  const [email, setEmail] = useState("a@example.com");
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
  const resend = () =>
    host.querySelector<HTMLButtonElement>("[role=group] button");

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
    expect(resend()?.disabled).toBe(true);
    expect(resend()?.textContent).toBe("inbox.wait 60");

    tick();
    expect(resend()?.textContent).toBe("inbox.wait 59");
    for (let second = 0; second < 59; second++) {
      tick();
    }
    expect(resend()?.disabled).toBe(false);
    act(() => resend()?.click());
    expect(send).toHaveBeenCalledExactlyOnceWith("a@example.com");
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
  });

  it("takes the focus from the form that was here", () => {
    act(() => root.render(<Flow />));
    expect(document.activeElement?.getAttribute("role")).toBe("group");
  });
});
