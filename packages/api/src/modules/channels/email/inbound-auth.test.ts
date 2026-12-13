import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  INBOUND_SIGNATURE_HEADER,
  isInboundAuthConfigured,
  SENDGRID_SIGNATURE_HEADER,
  SENDGRID_TIMESTAMP_HEADER,
  signInboundDelivery,
  verifyInboundDelivery,
} from "./inbound-auth";

import type { InboundAuthConfig } from "./inbound-auth";

const SECRET = "relay-secret-for-tests-0123456789abcdef";
const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;
const body = new TextEncoder().encode(
  JSON.stringify({ from: "a@b.co", text: "hi", messageId: "<m@b.co>" }),
);

const sendgrid = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const SENDGRID_PUBLIC_KEY = sendgrid.publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");

function sendgridSign(timestamp: string, payload: Uint8Array): string {
  return sign(
    "sha256",
    Buffer.concat([Buffer.from(timestamp), payload]),
    sendgrid.privateKey,
  ).toString("base64");
}

function verify(
  headers: Record<string, string>,
  payload: Uint8Array = body,
  config: InboundAuthConfig = {
    signingSecret: SECRET,
    sendgridPublicKey: SENDGRID_PUBLIC_KEY,
  },
) {
  return verifyInboundDelivery({
    body: payload,
    header: (name) => headers[name],
    config,
    nowMs: NOW_MS,
  });
}

describe("inbound email delivery authentication (#459)", () => {
  it("is configured only with a signing secret or a SendGrid key", () => {
    expect(isInboundAuthConfigured({})).toBe(false);
    expect(isInboundAuthConfigured({ signingSecret: SECRET })).toBe(true);
    expect(
      isInboundAuthConfigured({ sendgridPublicKey: SENDGRID_PUBLIC_KEY }),
    ).toBe(true);
  });

  it("accepts a fresh relay signature over the exact body", () => {
    const header = signInboundDelivery(SECRET, body, NOW_S);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verify({ [INBOUND_SIGNATURE_HEADER]: header })).toBe(true);
  });

  it("refuses missing, forged, stale and tampered relay signatures", () => {
    expect(verify({})).toBe(false);
    expect(verify({ [INBOUND_SIGNATURE_HEADER]: "garbage" })).toBe(false);
    expect(
      verify({
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          "another-secret-0123456789abcdef0123",
          body,
          NOW_S,
        ),
      }),
    ).toBe(false);
    expect(
      verify({
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          SECRET,
          body,
          NOW_S - 6 * 60,
        ),
      }),
    ).toBe(false);
    expect(
      verify({
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          SECRET,
          body,
          NOW_S + 6 * 60,
        ),
      }),
    ).toBe(false);
    const tampered = new TextEncoder().encode(
      JSON.stringify({
        from: "victim@x.co",
        text: "hi",
        messageId: "<m@b.co>",
      }),
    );
    expect(
      verify(
        {
          [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(SECRET, body, NOW_S),
        },
        tampered,
      ),
    ).toBe(false);
    // Unconfigured: even a correct signature is refused.
    expect(
      verify(
        {
          [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(SECRET, body, NOW_S),
        },
        body,
        {},
      ),
    ).toBe(false);
  });

  it("accepts a SendGrid Inbound Parse signature and refuses a forged one", () => {
    const timestamp = String(NOW_S);
    expect(
      verify({
        [SENDGRID_SIGNATURE_HEADER]: sendgridSign(timestamp, body),
        [SENDGRID_TIMESTAMP_HEADER]: timestamp,
      }),
    ).toBe(true);

    const attacker = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const forged = sign(
      "sha256",
      Buffer.concat([Buffer.from(timestamp), body]),
      attacker.privateKey,
    ).toString("base64");
    expect(
      verify({
        [SENDGRID_SIGNATURE_HEADER]: forged,
        [SENDGRID_TIMESTAMP_HEADER]: timestamp,
      }),
    ).toBe(false);
    // The timestamp is part of what is signed.
    expect(
      verify({
        [SENDGRID_SIGNATURE_HEADER]: sendgridSign(timestamp, body),
        [SENDGRID_TIMESTAMP_HEADER]: String(NOW_S - 1),
      }),
    ).toBe(false);
    // Older than SendGrid's retry window.
    const old = String(NOW_S - 4 * 24 * 60 * 60);
    expect(
      verify({
        [SENDGRID_SIGNATURE_HEADER]: sendgridSign(old, body),
        [SENDGRID_TIMESTAMP_HEADER]: old,
      }),
    ).toBe(false);
    expect(
      verify(
        {
          [SENDGRID_SIGNATURE_HEADER]: sendgridSign(timestamp, body),
          [SENDGRID_TIMESTAMP_HEADER]: timestamp,
        },
        body,
        { signingSecret: SECRET, sendgridPublicKey: "not-a-key" },
      ),
    ).toBe(false);
  });
});
