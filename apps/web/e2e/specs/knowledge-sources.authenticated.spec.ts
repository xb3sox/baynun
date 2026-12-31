import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import { DashboardPage } from "../pages/dashboard.page";

import type { Page } from "@playwright/test";

/**
 * The Add sources sheet on an agent's knowledge page. Text needs no S3 and no
 * network (the API falls back to a local embedder), so that path runs for
 * real. File uploads go through a mocked storage URL, process call and source
 * status (the worker indexes files; it does not run here), which keeps the
 * browser states (progress, cancel, retry) deterministic; the real upload
 * allocation and worker run are covered by the API tests.
 */

const noop = (): void => undefined;

/** A fresh workspace with one agent, created through the API. */
async function createAgent(page: Page, label: string) {
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);
  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E ${label} ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgs = await page.request.get("/api/auth/organization/list");
  const orgId = ((await orgs.json()) as { id: string; slug: string }[]).find(
    (item) => item.slug === slug,
  )?.id;
  expect(orgId).toBeTruthy();
  const created = await page.request.post(
    `/api/organizations/${orgId}/agents`,
    {
      data: { name: "Knowledge agent", slug: `know-${runId}` },
      headers: { origin },
    },
  );
  expect(created.status()).toBe(201);
  const { agent } = (await created.json()) as { agent: { id: string } };
  return { slug, origin, orgId, agentId: agent.id };
}

test("agent knowledge: open the sheet from the overview, reject unsupported files, list a processing source and delete it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { slug, origin, orgId, agentId } = await createAgent(page, "Knowledge");
  const organization = pathsConfig.dashboard.organization(slug);

  try {
    // Nothing to answer from yet: the health card on Test, the agent's home,
    // links to the sheet.
    await page.goto(localized(organization.agents.detail(agentId)));
    await page.getByRole("link", { name: "Add sources" }).click();
    await expect(page).toHaveURL(/\/knowledge\?add=website$/);
    const sheet = page.getByRole("dialog", { name: "Add sources" });
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("tab", { name: "Website", selected: true }),
    ).toBeVisible();

    // Files: an unsupported type is rejected before anything is uploaded.
    await sheet.getByRole("tab", { name: "Files" }).click();
    await page.getByTestId("knowledge-file-input").setInputFiles({
      name: "contract.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("not supported"),
    });
    await expect(
      sheet.getByRole("alert").filter({ hasText: "contract.docx" }),
    ).toContainText("This file type isn't supported");
    await expect(sheet.getByText("Uploading")).toHaveCount(0);

    // Closing returns focus to the control that opened the sheet.
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/knowledge$/);
    await expect(
      page.getByRole("button", { name: "Add sources" }).first(),
    ).toBeFocused();

    // A real source row in "processing" (an upload that was asked for but
    // not finished): no embedding provider or storage needed to list it.
    const allocated = await page.request.post(
      `/api/organizations/${orgId}/agents/${agentId}/sources/upload-url`,
      {
        data: {
          filename: "refund-policy.pdf",
          contentType: "application/pdf",
          sizeBytes: 2048,
        },
        headers: { origin },
      },
    );
    expect(allocated.status()).toBe(201);
    await page.reload();

    // The source is listed as processing, with its type and size.
    const row = page
      .getByRole("listitem")
      .filter({ hasText: "refund-policy.pdf" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Processing");
    await expect(row).toContainText("File");
    await expect(row).toContainText("2 kB");

    // Its name opens the source, at an address of its own.
    const name = row.getByRole("button", {
      name: "refund-policy.pdf",
      exact: true,
    });
    await name.click();
    const source = page.getByRole("dialog", { name: "refund-policy.pdf" });
    await expect(source).toContainText("Processing");
    await expect(source).toContainText("2 kB");
    await expect(page).toHaveURL(/\/knowledge\?source=[\w-]+$/);
    await page.keyboard.press("Escape");
    await expect(source).toBeHidden();
    await expect(page).toHaveURL(/\/knowledge$/);
    await expect(name).toBeFocused();

    // Clear from the keyboard or the touch target without losing the search context.
    const search = page.getByRole("searchbox", { name: "Search sources" });
    await search.fill("unmatched");
    await expect(row).toHaveCount(0);
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(row).toBeVisible();
    await search.fill("refund");
    await page
      .getByRole("button", { name: "Clear search", exact: true })
      .click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(row).toBeVisible();

    // Delete is in the row's menu, and asks first.
    const askToDelete = async () => {
      await row
        .getByRole("button", { name: "Actions for refund-policy.pdf" })
        .click();
      await page
        .getByRole("menuitem", { name: "Delete refund-policy.pdf" })
        .click();
    };
    const confirm = page.getByRole("dialog", { name: "Delete this source?" });
    await askToDelete();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toBeHidden();
    await expect(row).toBeVisible();
    await askToDelete();
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByText("No sources yet")).toBeVisible();
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("agent knowledge text: the sheet closes on success and keeps the text and the reason on failure", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { slug, agentId } = await createAgent(page, "Text");
  const organization = pathsConfig.dashboard.organization(slug);

  // The embedding provider is not available in CI, so the add call (queued,
  // 202) and the worker's result are answered here; the real indexing path
  // is covered by the API tests.
  let fail = true;
  let adds = 0;
  const deleted: string[] = [];
  await page.route("**/agents/*/sources/inline", async (route) => {
    adds += 1;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        jobId: `job-text-${adds}`,
        sourceId: `mock-text-${adds}`,
        status: "queued",
      }),
    });
  });
  await page.route("**/agents/*/sources/mock-text-*", async (route) => {
    const sourceId = new URL(route.request().url()).pathname.split("/").at(-1)!;
    if (route.request().method() === "DELETE") {
      deleted.push(sourceId);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ deleted: true, sourceId }),
      });
      return;
    }
    const now = new Date().toISOString();
    const reason = fail ? "No extractable text found in document" : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        source: {
          id: sourceId,
          name: "Return policy",
          type: "text",
          status: fail ? "failed" : "ready",
          totalChunks: fail ? 0 : 1,
          totalTokens: fail ? 0 : 10,
          createdAt: now,
          updatedAt: now,
          metadata: null,
          lastError: reason,
        },
        job: {
          id: `job-text-${adds}`,
          status: fail ? "failed" : "completed",
          error: reason,
        },
      }),
    });
  });

  try {
    await page.goto(
      localized(`${organization.agents.knowledge(agentId)}?add=text`),
    );
    const sheet = page.getByRole("dialog", { name: "Add sources" });
    const panel = sheet.getByRole("tabpanel");
    await expect(panel).toBeVisible();

    await panel.getByRole("button", { name: "Add text" }).click();
    await expect(panel.getByText("Enter a title.")).toBeVisible();
    await expect(panel.getByText("Paste the text first.")).toBeVisible();

    await panel.getByLabel("Title").fill("Return policy");
    // The count shows only when the text comes near the limit.
    const content = panel.getByLabel("Content");
    await content.fill("a".repeat(450_053));
    await expect(panel.getByText("450,053 / 500,000 characters")).toBeVisible();
    await content.fill("Returns are accepted within 14 days with the receipt.");
    await expect(panel.getByText("/ 500,000 characters")).toHaveCount(0);

    await panel.getByRole("button", { name: "Add text" }).click();
    await expect(panel.getByRole("alert")).toContainText(
      "Couldn't add the text",
    );
    await expect(panel.getByRole("alert")).toContainText(
      "No readable text found. Write it in words.",
    );
    await expect(panel.getByLabel("Title")).toHaveValue("Return policy");
    // The failed source is removed, so a resubmit leaves no failed copy.
    expect(deleted).toEqual(["mock-text-1"]);

    fail = false;
    await panel.getByRole("button", { name: "Add text" }).click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/knowledge$/);
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("agent knowledge files: a failed processing step retries without uploading again, and a canceled upload cleans up and can be retried", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { slug, origin, agentId } = await createAgent(page, "Files");
  const organization = pathsConfig.dashboard.organization(slug);

  // Storage and processing are mocked; everything else is the real API.
  let uploadsRequested = 0;
  let processCalls = 0;
  const deleted: string[] = [];
  let storageGate: Promise<void> = Promise.resolve();
  let releaseStorage: () => void = noop;
  let storagePuts = 0;
  let allocationGate: Promise<void> = Promise.resolve();
  let releaseAllocation: () => void = noop;
  let releaseDelete: () => void = noop;
  const deleteGate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });

  await page.route("**/agents/*/sources/upload-url", async (route) => {
    uploadsRequested += 1;
    const sourceId = `mock-${uploadsRequested}`;
    await allocationGate;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        sourceId,
        uploadUrl: `${origin}/mock-storage/${sourceId}`,
        storagePath: "mock",
      }),
    });
  });
  await page.route("**/mock-storage/**", async (route) => {
    storagePuts += 1;
    await storageGate;
    await route.fulfill({ status: 200, body: "" });
  });
  // Processing is queued (202); the worker's result is read from the source.
  await page.route("**/agents/*/sources/mock-*/process", async (route) => {
    processCalls += 1;
    const sourceId = new URL(route.request().url()).pathname.split("/").at(-2)!;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        jobId: `job-${processCalls}`,
        sourceId,
        status: "queued",
      }),
    });
  });
  await page.route("**/agents/*/sources/mock-*", async (route) => {
    if (route.request().method() === "GET") {
      // The first processing run fails with a reason; later ones succeed.
      const failed = processCalls === 1;
      const now = new Date().toISOString();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source: {
            id: new URL(route.request().url()).pathname.split("/").at(-1),
            name: "mock",
            type: "file",
            status: failed ? "failed" : "ready",
            totalChunks: failed ? 0 : 1,
            totalTokens: failed ? 0 : 10,
            createdAt: now,
            updatedAt: now,
            metadata: null,
            lastError: failed
              ? "Unsupported content type: Invalid PDF signature"
              : null,
          },
          job: {
            id: `job-${processCalls}`,
            status: failed ? "failed" : "completed",
            error: failed
              ? "Unsupported content type: Invalid PDF signature"
              : null,
          },
        }),
      });
      return;
    }
    if (route.request().method() === "DELETE") {
      await deleteGate;
      deleted.push(new URL(route.request().url()).pathname.split("/").at(-1)!);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ deleted: true }),
      });
      return;
    }
    await route.fallback();
  });

  try {
    await page.goto(
      localized(`${organization.agents.knowledge(agentId)}?add=files`),
    );
    const sheet = page.getByRole("dialog", { name: "Add sources" });
    await expect(sheet).toBeVisible();
    const input = page.getByTestId("knowledge-file-input");

    // Processing fails with the server's reason, then succeeds on retry.
    await input.setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Refunds within 14 days."),
    });
    const notes = sheet.getByRole("listitem").filter({ hasText: "notes.txt" });
    await expect(notes).toContainText("Failed");
    await expect(notes).toContainText(
      "This isn't a valid PDF. Save it again, then upload it.",
    );
    await notes.getByRole("button", { name: "Try again" }).click();
    await expect(notes).toContainText("Ready");
    expect(uploadsRequested).toBe(1);

    // Cancel while the transfer is held, then retry.
    storageGate = new Promise<void>((resolve) => {
      releaseStorage = resolve;
    });
    await input.setInputFiles({
      name: "slow.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Hours"),
    });
    const slow = sheet.getByRole("listitem").filter({ hasText: "slow.md" });
    await expect(slow).toContainText("Uploading");
    await slow.getByRole("button", { name: "Cancel" }).click();
    await expect(slow).toContainText("Canceled");

    // Retry while the canceled upload's source is still being deleted: the new
    // upload must start and finish, and the old source is removed afterwards.
    releaseStorage();
    await slow.getByRole("button", { name: "Try again" }).click();
    await expect(slow).toContainText("Ready");
    expect(uploadsRequested).toBe(3);
    expect(deleted).toEqual([]);
    releaseDelete();
    await expect.poll(() => deleted).toEqual(["mock-2"]);

    // Cancel before the server has even answered the upload request: the
    // source it allocates meanwhile must still be deleted, and nothing uploaded.
    const putsBefore = storagePuts;
    allocationGate = new Promise<void>((resolve) => {
      releaseAllocation = resolve;
    });
    await input.setInputFiles({
      name: "early.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("cancel me early"),
    });
    const early = sheet.getByRole("listitem").filter({ hasText: "early.txt" });
    await expect.poll(() => uploadsRequested).toBe(4);
    await early.getByRole("button", { name: "Cancel" }).click();
    await expect(early).toContainText("Canceled");
    releaseAllocation();
    await expect.poll(() => deleted).toEqual(["mock-2", "mock-4"]);
    expect(storagePuts).toBe(putsBefore);
  } finally {
    releaseStorage();
    releaseAllocation();
    releaseDelete();
    await deleteOrganization(page, slug);
  }
});

test("agent knowledge sheet in Arabic at phone width is right-to-left, full width and does not scroll sideways", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { slug, agentId } = await createAgent(page, "Arabic");
  const organization = pathsConfig.dashboard.organization(slug);

  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(
      localized(`${organization.agents.knowledge(agentId)}?add=files`, "ar"),
    );
    const sheet = page.getByRole("dialog", { name: "إضافة مصادر" });
    await expect(sheet).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    for (const name of ["موقع إلكتروني", "ملفات", "نص", "أسئلة وأجوبة"]) {
      await expect(sheet.getByRole("tab", { name })).toBeVisible();
    }
    const box = await sheet.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(360);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    await page.getByTestId("knowledge-file-input").setInputFiles({
      name: "عقد.docx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("x"),
    });
    await expect(sheet.getByRole("alert")).toContainText("نوع الملف غير مدعوم");
  } finally {
    await deleteOrganization(page, slug);
  }
});
