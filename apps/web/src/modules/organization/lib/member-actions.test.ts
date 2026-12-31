import { describe, expect, it } from "vitest";

import { MemberRole } from "@workspace/auth";

import { memberActions } from "./member-actions";

const { OWNER, ADMIN, MEMBER } = MemberRole;

const actions = (
  viewerRole: MemberRole | undefined,
  role: MemberRole,
  more: Partial<Parameters<typeof memberActions>[0]> = {},
) =>
  memberActions({
    viewerRole,
    canUpdate: true,
    canDelete: true,
    member: { role },
    isMe: false,
    hasOtherOwner: false,
    ...more,
  });

const ALL = { canChangeRole: true, canRemove: true };
const NONE = { canChangeRole: false, canRemove: false };

describe("what a person may do to a member", () => {
  it("reaches roles at or below their own, never above", () => {
    expect(actions(OWNER, OWNER)).toEqual(ALL);
    expect(actions(OWNER, MEMBER)).toEqual(ALL);
    expect(actions(ADMIN, ADMIN)).toEqual(ALL);
    expect(actions(ADMIN, OWNER)).toEqual(NONE);
  });

  it("follows what the role itself allows", () => {
    expect(
      actions(MEMBER, MEMBER, { canUpdate: false, canDelete: false }),
    ).toEqual(NONE);
    expect(actions(ADMIN, MEMBER, { canDelete: false })).toEqual({
      canChangeRole: true,
      canRemove: false,
    });
  });

  it("is nothing while the role is unknown", () => {
    expect(actions(undefined, MEMBER)).toEqual(NONE);
  });

  it("keeps the last owner in place", () => {
    expect(actions(OWNER, OWNER, { isMe: true })).toEqual(NONE);
    expect(actions(OWNER, OWNER, { isMe: true, hasOtherOwner: true })).toEqual(
      ALL,
    );
    expect(actions(ADMIN, ADMIN, { isMe: true })).toEqual(ALL);
  });
});
