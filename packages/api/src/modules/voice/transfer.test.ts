/**
 * Issue #528: handing a live call to a person, with fake speech providers
 * and a fake telephony bridge. No real provider is ever called.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { handleInboundCall } from "./call";
import {
  createFakeCallTransport,
  createFakeSpeechToText,
  createFakeTextToSpeech,
} from "./fake";
import { endInboundCall, respondToCaller, startInboundCall } from "./service";
import {
  buildTransferSummary,
  getCallHandoffState,
  loadCallUtterances,
  logCallTransfer,
  storeVoicemail,
  transferPromptsOf,
  transferToStaff,
} from "./transfer";

import type { CallTransport } from "./providers";
import type { VoiceCallRow } from "./service";

vi.mock("./service", () => ({
  startInboundCall: vi.fn<typeof startInboundCall>(),
  respondToCaller: vi.fn<typeof respondToCaller>(),
  endInboundCall: vi.fn<typeof endInboundCall>(async () => null),
  voiceLanguageOf: () => "en-US",
  voiceGreetingOf: () => "",
}));

vi.mock("./transfer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./transfer")>()),
  getCallHandoffState: vi.fn<typeof getCallHandoffState>(),
  loadCallUtterances: vi.fn<typeof loadCallUtterances>(async () => [
    "what time do you open",
    "agent",
  ]),
  logCallTransfer: vi.fn<typeof logCallTransfer>(async () => undefined),
  storeVoicemail: vi.fn<typeof storeVoicemail>(async () => undefined),
}));

const call = {
  id: "call_1",
  workspaceId: "ws_1",
  conversationId: "conv_1",
  fromNumber: "+966500000001",
} as VoiceCallRow;

const providers = () => ({
  stt: createFakeSpeechToText(),
  tts: createFakeTextToSpeech(),
});

const prompts = transferPromptsOf("en-US");
const words = (text: string) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `en-US:${w}`)
    .join(" ");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(startInboundCall).mockResolvedValue({
    kind: "answer",
    call,
    foundAgent: {} as never,
    maxDurationMs: 60_000,
  });
  // The caller asks for a person on their second utterance: the chat
  // pipeline escalates the conversation (request or handoff rule).
  vi.mocked(respondToCaller).mockImplementation(async (_c, _a, text) =>
    text === "agent" ? "Sure, let me get someone." : `You said ${text}`,
  );
  vi.mocked(getCallHandoffState).mockImplementation(async () => ({
    needsHuman: vi
      .mocked(respondToCaller)
      .mock.calls.some(([, , text]) => text === "agent"),
    assignedUserId: "user_9",
    isAfterHours: false,
  }));
});

const request = {
  provider: "fake",
  providerCallId: "p1",
  from: "+966500000001",
  to: "+966110000000",
};

describe("live call transfer", () => {
  it("transfers to the assigned teammate with a summary and logs it", async () => {
    const transport = createFakeCallTransport({
      answerTransfer: () => ({ answered: true }),
    });
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
    });
    transport.say("what time do you open");
    await transport.waitForPlayed("en-US:open");
    transport.say("agent");

    await expect(outcome).resolves.toMatchObject({
      answered: true,
      status: "completed",
    });
    expect(transport.transfers).toEqual([
      {
        target: { kind: "browser", userId: "user_9" },
        summary: "+966500000001 · “what time do you open” · “agent”",
      },
    ]);
    expect(transport.played.join(" ")).toContain(words(prompts.connecting));
    // The staff member has the caller now: we never hang up on them.
    expect(transport.hungUp).toBe(false);
    expect(logCallTransfer).toHaveBeenCalledWith(
      call,
      { connected: true, target: { kind: "browser", userId: "user_9" } },
      expect.any(String),
    );
    expect(endInboundCall).toHaveBeenCalledWith(
      "call_1",
      { status: "completed", reason: "transferred" },
      expect.any(Date),
    );
  });

  it("tries a staff phone first, then the next target", async () => {
    const transport = createFakeCallTransport({
      answerTransfer: (target) =>
        target.kind === "phone"
          ? { answered: false, reason: "busy" }
          : { answered: true },
    });
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
      transferTargets: (state) => [
        { kind: "phone", number: "+966555000000" },
        ...(state.assignedUserId
          ? [{ kind: "browser" as const, userId: state.assignedUserId }]
          : []),
      ],
    });
    transport.say("agent");
    await outcome;
    expect(transport.transfers.map((t) => t.target.kind)).toEqual([
      "phone",
      "browser",
    ]);
  });

  it("takes a voicemail and logs a callback request when no one answers", async () => {
    const transport = createFakeCallTransport({
      answerTransfer: () => ({ answered: false, reason: "no_answer" }),
    });
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
    });
    transport.say("agent");
    await transport.waitForPlayed(words(prompts.voicemail));
    transport.say("please call me about my order");

    await outcome;
    expect(logCallTransfer).toHaveBeenCalledWith(
      call,
      { connected: false, reason: "no_answer" },
      expect.any(String),
    );
    expect(storeVoicemail).toHaveBeenCalledWith(
      call,
      "please call me about my order",
      2,
    );
    expect(transport.played.join(" ")).toContain(words(prompts.thanks));
    expect(transport.hungUp).toBe(true);
    expect(endInboundCall).toHaveBeenCalledWith(
      "call_1",
      { status: "completed", reason: "voicemail" },
      expect.any(Date),
    );
  });

  it("keeps speech said on hold out of the voicemail", async () => {
    const ring: { answer?: () => void } = {};
    const transport = createFakeCallTransport({
      answerTransfer: () =>
        new Promise((resolve) => {
          ring.answer = () => resolve({ answered: false, reason: "no_answer" });
        }),
    });
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
    });
    transport.say("agent");
    await vi.waitFor(() => expect(ring.answer).toBeDefined());
    transport.say("hello?");
    await new Promise((r) => setTimeout(r, 10));
    ring.answer?.();
    await transport.waitForPlayed(words(prompts.voicemail));
    transport.say("call me back please");

    await outcome;
    expect(storeVoicemail).toHaveBeenCalledTimes(1);
    expect(storeVoicemail).toHaveBeenCalledWith(call, "call me back please", 3);
    expect(transport.played.join(" ")).toContain(words(prompts.thanks));
  });

  it("goes to voicemail when the bridge cannot transfer", async () => {
    const transport = createFakeCallTransport();
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
    });
    transport.say("agent");
    await transport.waitForPlayed(words(prompts.voicemail));
    transport.hangUpCaller();
    await outcome;
    expect(logCallTransfer).toHaveBeenCalledWith(
      call,
      { connected: false, reason: "unsupported" },
      expect.any(String),
    );
    expect(storeVoicemail).not.toHaveBeenCalled();
  });

  it("keeps the AI on the call while no one is needed", async () => {
    const transport = createFakeCallTransport({
      answerTransfer: () => ({ answered: true }),
    });
    const outcome = handleInboundCall({
      request,
      transport,
      providers: providers(),
    });
    transport.say("hello");
    await transport.waitForPlayed("en-US:hello");
    transport.hangUpCaller();
    await outcome;
    expect(transport.transfers).toEqual([]);
    expect(loadCallUtterances).not.toHaveBeenCalled();
  });
});

describe("transfer helpers", () => {
  it("summarizes who called and what they said, briefly", () => {
    expect(
      buildTransferSummary({
        fromNumber: "+966500000001",
        utterances: ["  متى   تفتحون ", "", "أبغى موظف"],
      }),
    ).toBe("+966500000001 · “متى تفتحون” · “أبغى موظف”");
    const long = buildTransferSummary({
      fromNumber: "anonymous",
      utterances: ["x".repeat(1_000)],
    });
    expect(long.length).toBe(400);
    expect(long.endsWith("…")).toBe(true);
  });

  it("treats a failing bridge as no answer and stops when the call ends", async () => {
    const transfer = vi.fn<NonNullable<CallTransport["transfer"]>>(async () => {
      throw new Error("sip down");
    });
    const transport = { ...createFakeCallTransport(), transfer };
    await expect(
      transferToStaff(transport, [{ kind: "browser", userId: "u" }], "s"),
    ).resolves.toEqual({ connected: false, reason: "failed" });

    const aborted = AbortSignal.abort();
    await expect(
      transferToStaff(
        transport,
        [{ kind: "browser", userId: "u" }],
        "s",
        aborted,
      ),
    ).resolves.toEqual({ connected: false, reason: "caller_hung_up" });
    expect(transfer).toHaveBeenCalledTimes(1);
    await expect(transferToStaff(transport, [], "s")).resolves.toEqual({
      connected: false,
      reason: "no_target",
    });
  });

  it("speaks Arabic prompts unless the call is in English", () => {
    expect(transferPromptsOf("ar-SA").connecting).toMatch(/أحوّلك/);
    expect(transferPromptsOf("en-US").connecting).toMatch(/connecting/);
  });
});
