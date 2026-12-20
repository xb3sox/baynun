import { describe, expect, it } from "vitest";

import { MemberRole, UserRole } from "../../types";
import {
  generateName,
  getPlaceholderAvatar,
  getAllRolesAtOrAbove,
  getAllRolesAtOrBelow,
  getUrl,
  hasAdminPermission,
  isVerifiedUser,
  toMemberRole,
} from "../utils";

import type { User } from "../../types";

const BASE_URL = "http://localhost:3000";

describe("getUrl", () => {
  it("should use trusted x-url header if present", () => {
    const request = new Request(BASE_URL, {
      headers: { "x-url": "http://localhost:3000/path" },
    });
    const url = getUrl({ request });
    expect(url.toString()).toBe("http://localhost:3000/path");
  });

  it("should merge params from passed url into x-url", () => {
    const request = new Request(BASE_URL, {
      headers: { "x-url": "http://localhost:3000?foo=bar" },
    });
    const url = getUrl({
      request,
      url: "https://ignored.com?baz=qux&foo=new",
    });
    expect(url.searchParams.get("foo")).toBe("bar");
    expect(url.searchParams.get("baz")).toBe("qux");
    expect(url.origin).toBe("http://localhost:3000");
  });

  it("should ignore untrusted x-url and fall back to request url", () => {
    const request = new Request(BASE_URL, {
      headers: { "x-url": "https://evil.com/phish" },
    });
    const url = getUrl({ request });
    expect(url.origin).toBe(BASE_URL);
    expect(url.hostname).toBe("localhost");
  });

  it("should ignore expo-origin and mobile-scheme x-url (mobile app removed)", () => {
    const request = new Request(BASE_URL, {
      headers: {
        "expo-origin": "exp://192.168.1.1:8081",
        "x-url": "baynun://setup/auth/join",
      },
    });
    const url = getUrl({
      request,
      url: "http://localhost:3000/api/auth/magic-link/verify?token=abc",
    });
    expect(url.toString()).toBe(
      "http://localhost:3000/api/auth/magic-link/verify?token=abc",
    );
  });

  it("should fallback to request url for web", () => {
    const request = new Request("https://web.com/current");
    const url = getUrl({ request });
    expect(url.toString()).toBe("https://web.com/current");
  });

  it("should use provided url for web if no headers", () => {
    const request = new Request("https://web.com");
    const url = getUrl({ request, url: "https://target.com/page" });
    expect(url.toString()).toBe("https://target.com/page");
  });

  it("should append type param if provided", () => {
    const request = new Request("https://web.com");
    const url = getUrl({ request, type: "invite" });
    expect(url.searchParams.get("type")).toBe("invite");
  });
});

describe("generateName", () => {
  it("should generate name from email", () => {
    expect(generateName("john.doe@example.com")).toBe("john.doe");
  });

  it.each([[undefined, null, "john.doe@example.com"]])(
    "should fallback to Anonymous if email is empty",
    (email) => {
      expect(generateName(email)).toBe("Anonymous");
    },
  );
});

describe("getPlaceholderAvatar", () => {
  it("returns an inline SVG data URL (allowed by img-src data:), no remote host", () => {
    const avatar = getPlaceholderAvatar("me+admin");
    expect(avatar.startsWith("data:image/svg+xml,")).toBe(true);
    const svg = decodeURIComponent(avatar.slice("data:image/svg+xml,".length));
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it("is stable per name and differs between names", () => {
    expect(getPlaceholderAvatar("me+user")).toBe(
      getPlaceholderAvatar("me+user"),
    );
    expect(getPlaceholderAvatar("me+user")).not.toBe(
      getPlaceholderAvatar("me+admin"),
    );
  });
});

describe("getAllRolesAtOrBelow", () => {
  it.each([
    [MemberRole.OWNER, [MemberRole.MEMBER, MemberRole.ADMIN, MemberRole.OWNER]],
    [MemberRole.MEMBER, [MemberRole.MEMBER]],
  ])("should return correct roles for %s", (inputRole, expectedRoles) => {
    const roles = getAllRolesAtOrBelow(inputRole);
    expect(roles).toEqual(expectedRoles);
  });
});

describe("getAllRolesAtOrAbove", () => {
  it.each([
    [MemberRole.OWNER, [MemberRole.OWNER]],
    [
      MemberRole.MEMBER,
      [MemberRole.MEMBER, MemberRole.ADMIN, MemberRole.OWNER],
    ],
  ])("should return correct roles for %s", (inputRole, expectedRoles) => {
    const roles = getAllRolesAtOrAbove(inputRole);
    expect(roles).toEqual(expectedRoles);
  });
});

describe("hasAdminPermission", () => {
  it("should return true if user has ADMIN role", () => {
    const user = { role: UserRole.ADMIN } as User;
    expect(hasAdminPermission(user)).toBe(true);
  });

  it("should return true if user has multiple roles including ADMIN", () => {
    const user = { role: `${UserRole.USER},${UserRole.ADMIN}` } as User;
    expect(hasAdminPermission(user)).toBe(true);
  });

  it("should return false if user does not have ADMIN role", () => {
    const user = { role: UserRole.USER } as User;
    expect(hasAdminPermission(user)).toBe(false);
  });

  it("should return false if user is missing role", () => {
    const user = {} as User;
    expect(hasAdminPermission(user)).toBe(false);
  });
});

describe("toMemberRole", () => {
  it.each([[MemberRole.MEMBER], [MemberRole.ADMIN], [MemberRole.OWNER]])(
    "should return same role if valid (%s)",
    (role) => {
      expect(toMemberRole(role)).toBe(role);
    },
  );

  it.each([[undefined], [123], [{}], [null]])(
    "should default to MEMBER if unknown input is provided",
    (input) => {
      expect(toMemberRole(input)).toBe(MemberRole.MEMBER);
    },
  );
});

describe("isVerifiedUser", () => {
  it("accepts verified non-anonymous users", () => {
    expect(isVerifiedUser({ isAnonymous: false, emailVerified: true })).toBe(
      true,
    );
    expect(isVerifiedUser({ isAnonymous: null, emailVerified: true })).toBe(
      true,
    );
  });

  it("rejects anonymous and unverified users", () => {
    expect(isVerifiedUser({ isAnonymous: true, emailVerified: true })).toBe(
      false,
    );
    expect(isVerifiedUser({ isAnonymous: false, emailVerified: false })).toBe(
      false,
    );
  });
});
