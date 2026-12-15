import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onError } from "../../utils/on-error";
import { whatsappBetaGate } from "./beta-gate";

const app = new Hono<{ Variables: { locale: string } }>()
  .use(whatsappBetaGate)
  .get("/connections", (c) => c.json({ ok: true }))
  .post("/connections", (c) => c.json({ ok: true }))
  .patch("/connections/1", (c) => c.json({ ok: true }))
  .onError(onError);

const FLAG = "NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT";

/** Issue #849: WhatsApp connect stays closed until its flag is on. */
describe("whatsappBetaGate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects connecting and changing WhatsApp while the flag is off", async () => {
    vi.stubEnv(FLAG, undefined);
    expect((await app.request("/connections", { method: "POST" })).status).toBe(
      404,
    );
    expect(
      (await app.request("/connections/1", { method: "PATCH" })).status,
    ).toBe(404);
  });

  it("keeps reads open while the flag is off", async () => {
    vi.stubEnv(FLAG, undefined);
    expect((await app.request("/connections")).status).toBe(200);
  });

  it("lets writes through once the flag is on", async () => {
    vi.stubEnv(FLAG, "true");
    expect((await app.request("/connections", { method: "POST" })).status).toBe(
      200,
    );
  });
});
