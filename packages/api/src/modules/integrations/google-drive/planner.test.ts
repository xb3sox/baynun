import { describe, expect, it } from "vitest";

import { planDriveImport } from "./router";

const ids = (count: number, prefix = "f") =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

describe("planDriveImport", () => {
  it("imports a large folder in turns, new files first", () => {
    const folder = ids(21);
    const first = planDriveImport({
      fileIds: [],
      folderFileIds: folder,
      imported: new Set(),
    });
    expect(first.batch).toEqual(folder.slice(0, 20));
    expect(first.skipped).toBe(1);

    const second = planDriveImport({
      fileIds: [],
      folderFileIds: folder,
      imported: new Set(first.batch),
    });
    expect(second.batch[0]).toBe("f20");
    expect(second.batch).toHaveLength(20);
    // Every file has a source now: nothing is left to add.
    expect(second.skipped).toBe(0);
  });

  it("keeps picked files first and counts only new folder files", () => {
    const plan = planDriveImport({
      fileIds: ["picked"],
      folderFileIds: ids(25),
      imported: new Set(ids(10)),
    });
    expect(plan.batch[0]).toBe("picked");
    expect(plan.batch.slice(1, 16)).toEqual(ids(25).slice(10));
    // 15 new files, 19 slots after the picked one: none left out.
    expect(plan.skipped).toBe(0);
  });
});
