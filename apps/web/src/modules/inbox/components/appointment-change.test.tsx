// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appointments } from "~/modules/appointments/lib/api";

import { mount, unmountAll } from "../lib/test-dom";
import { AppointmentChange } from "./appointment-change";

import type { AppointmentEvent } from "../lib/state";

vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const ORG = "org-1";
const CONVERSATION = "conv-1";

const show = async (event: AppointmentEvent) => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData<{ id: string; timezone: string }[]>(
    [...appointments.queries.forConversation(ORG, CONVERSATION).queryKey],
    [{ id: "appt-1", timezone: "Asia/Riyadh" }],
  );
  const { host } = await mount(
    <QueryClientProvider client={client}>
      <AppointmentChange
        event={event}
        organizationId={ORG}
        conversationId={CONVERSATION}
      />
    </QueryClientProvider>,
  );
  return host;
};

afterEach(unmountAll);

describe("AppointmentChange", () => {
  it("says the new time in the appointment's own time zone", async () => {
    const host = await show({
      appointmentId: "appt-1",
      action: "reschedule",
      time: "2027-01-05T14:00:00.000Z",
    });
    expect(host.textContent).toMatch(
      /^appointments\.done\.reschedule: Tue, Jan 5, 5:00\sPM$/,
    );
  });

  it("leaves the time out when nobody can say it right", async () => {
    const unknown = await show({
      appointmentId: "appt-2",
      action: "confirm",
      time: "2027-01-05T14:00:00.000Z",
    });
    expect(unknown.textContent).toBe("appointments.done.confirm");
    const closed = await show({
      appointmentId: "appt-1",
      action: "cancel",
      time: null,
    });
    expect(closed.textContent).toBe("appointments.done.cancel");
  });
});
