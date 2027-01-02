// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";

import { forgetDrafts, forgetSent, keepDraft, readDraft } from "./kept-draft";

const owner = (conversationId: string, userId = "reem") => ({
  userId,
  organizationId: "org",
  conversationId,
});
const draft = (conversationId: string, reply: string, note = "") => ({
  ...owner(conversationId),
  reply,
  note,
  isNote: false,
  attempts: {},
});

beforeEach(() => sessionStorage.clear());

it("keeps the newest twenty chats", () => {
  for (let n = 1; n <= 21; n++) keepDraft(draft(`c${n}`, `Reply ${n}`));
  expect(readDraft(owner("c1"))).toBeNull();
  expect(readDraft(owner("c2"))?.reply).toBe("Reply 2");
  // Writing in it again makes it the newest.
  keepDraft(draft("c2", "Reply 2, longer"));
  keepDraft(draft("c22", "Reply 22"));
  expect(readDraft(owner("c2"))?.reply).toBe("Reply 2, longer");
  expect(readDraft(owner("c3"))).toBeNull();
});

it("keeps nothing of an emptied box", () => {
  keepDraft(draft("c1", "Reply"));
  keepDraft(draft("c1", ""));
  expect(readDraft(owner("c1"))).toBeNull();
});

it("forgets what was sent, not what was written since", () => {
  keepDraft(draft("c1", "Reply", "Note"));
  forgetSent(owner("c1"), "reply", "Another reply");
  expect(readDraft(owner("c1"))?.reply).toBe("Reply");
  forgetSent(owner("c1"), "reply", "Reply");
  expect(readDraft(owner("c1"))).toMatchObject({ reply: "", note: "Note" });
});

it("throws everything of another person away", () => {
  keepDraft(draft("c1", "Reply"));
  expect(readDraft(owner("c2", "sara"))).toBeNull();
  expect(readDraft(owner("c1"))).toBeNull();
  keepDraft(draft("c1", "Reply"));
  keepDraft({ ...draft("c2", "Hers"), userId: "sara" });
  expect(readDraft(owner("c1"))).toBeNull();
});

it("forgets all of them, and survives what it cannot read", () => {
  keepDraft(draft("c1", "Reply"));
  forgetDrafts();
  expect(readDraft(owner("c1"))).toBeNull();
  sessionStorage.setItem("inbox-kept-draft", '{"userId":"reem"}');
  expect(readDraft(owner("c1"))).toBeNull();
});
