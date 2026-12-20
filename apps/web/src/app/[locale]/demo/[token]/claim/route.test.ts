import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import {
  demoClaimPath,
  demoClaimLinkPath,
} from "~/modules/marketing/demo/links";

import { GET } from "./route";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const KEY = "k3y_k3y-K3Y_k3y-k3y_k3y-k3y_k3yX";

const call = (query: string, locale = "ar") =>
  GET(
    new NextRequest(
      `https://baynun.example/${locale}/demo/${TOKEN}/claim${query}`,
    ),
    { params: Promise.resolve({ locale, token: TOKEN }) },
  );

describe("demo claim link (issue #580)", () => {
  it("swaps the claim key for an httpOnly cookie and redirects to the clean demo page", async () => {
    const res = await call(`?key=${KEY}`);

    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe(`/ar/demo/${TOKEN}`);
    expect(location.search).toBe("");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toContain("no-store");

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`demo_claim_${TOKEN}=${KEY}`);
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie).toContain("Path=/");
  });

  it("sets no cookie for a malformed key, and still drops it from the URL", async () => {
    const res = await call("?key=%3Cscript%3E");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(new URL(res.headers.get("location") ?? "").search).toBe("");
  });

  it("keeps the key out of every redirect target it builds", () => {
    expect(demoClaimLinkPath(TOKEN, KEY)).toBe(
      `/demo/${TOKEN}/claim?key=${KEY}`,
    );
    const signup = demoClaimPath(TOKEN);
    expect(signup).not.toContain("key");
    expect(new URLSearchParams(signup.split("?")[1]).get("redirectTo")).toBe(
      `/demo/${TOKEN}`,
    );
  });
});
