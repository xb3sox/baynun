import { expect, test, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { seedWaitingConversations } from "../helpers/database";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";

import type { PageHealth } from "../helpers/page-health";

const SETTLE_MS = 1_500;

// The user menu is the avatar button at the end of the top bar (#271).
const USER_MENU = 'header [aria-haspopup="menu"][aria-label^="Account menu"]';

/** A fresh workspace through the API, with one agent so the palette has one. */
const withWorkspace = async (
  page: Page,
  run: (workspace: {
    id: string;
    name: string;
    agentId: string;
    slug: string;
    agentName: string;
    routes: ReturnType<typeof pathsConfig.dashboard.organization>;
  }) => Promise<void>,
) => {
  await page.goto(localized("/"));
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-shell-${runId}`;
  const name = `E2E Shell ${runId}`;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const { id } = (await created.json()) as { id: string };
  try {
    const agentName = `Shell Bot ${runId}`;
    const agent = await page.request.post(`/api/organizations/${id}/agents`, {
      data: { name: agentName, slug: `shell-${runId}` },
      headers: { origin },
    });
    expect(agent.status()).toBe(201);
    const agentId = ((await agent.json()) as { agent: { id: string } }).agent
      .id;

    await run({
      id,
      name,
      agentId,
      slug,
      agentName,
      routes: pathsConfig.dashboard.organization(slug),
    });
  } finally {
    await deleteOrganization(page, slug);
  }
};

/**
 * Opens a workspace page and lets the "set active organization" round trip
 * (which refreshes the session shortly after load) finish, so menus opened by
 * a test are not re-rendered under it.
 */
const gotoWorkspace = async (page: Page, path: string) => {
  const settled = page
    .waitForResponse((response) => response.url().includes("set-active"), {
      timeout: 5_000,
    })
    .catch(() => undefined);
  await page.goto(localized(path));
  await settled;
  await page.waitForLoadState("networkidle");
};

const expectHealthy = async (page: Page, health: PageHealth) => {
  await page.waitForTimeout(SETTLE_MS);
  expect(health.errors).toEqual([]);
};

test("primary nav lists the owner's destinations in order, with no dead links", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, async ({ routes }) => {
    await gotoWorkspace(page, routes.index);
    const names = await page
      .locator('[data-slot="sidebar"] [data-sidebar="menu"] a')
      .evaluateAll((links) =>
        links.map((link) => link.textContent?.trim() ?? ""),
      );
    expect(names).toEqual([
      "Home",
      "Inbox",
      // The Customers pages (#287, #480): the main nav never swaps for a sub-nav.
      "Contacts",
      "Leads",
      "Appointments",
      // Admin-only (#647); the e2e owner sees it.
      "Missions",
      "Agents",
      "Analytics",
      "Settings",
    ]);
    // No group has a heading on screen; a screen reader hears the name.
    await expect(
      page.locator('[data-slot="sidebar"] [data-sidebar="group-label"]'),
    ).toHaveCount(0);
    await expect(
      page
        .locator('[data-slot="sidebar"]')
        .getByRole("list", { name: "Customers", exact: true })
        .getByRole("link"),
    ).toHaveText(["Contacts", "Leads", "Appointments", "Missions"]);
    // Empty inbox: no queue badge, and the link reads just "Inbox".
    await expect(
      page.locator('[data-slot="sidebar"] [data-sidebar="menu"] a', {
        hasText: "Inbox",
      }),
    ).toHaveAccessibleName("Inbox");
    await expect(page.locator('[data-slot="inbox-nav-badge"]')).toHaveCount(0);
    // Help, theme and language moved to the user menu.
    await expect(page.getByRole("link", { name: "Support" })).toHaveCount(0);
    await expectHealthy(page, health);
  });
});

test("Inbox shows the waiting queue with a translated accessible name", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, async ({ id, agentId, routes }) => {
    // No public API creates a waiting conversation without a model provider.
    await seedWaitingConversations({ workspaceId: id, agentId, count: 2 });
    const inboxLink = page.locator(
      '[data-slot="sidebar"] [data-sidebar="menu"] a[href$="/inbox"]',
    );

    // Server-rendered with the count, and it survives hydration.
    await gotoWorkspace(page, routes.index);
    await expect(inboxLink).toHaveAccessibleName("Inbox 2 waiting");
    await expect(inboxLink.locator('[data-slot="inbox-nav-badge"]')).toHaveText(
      "2",
    );
    await expectHealthy(page, health);

    // A narrow menu has no room for the count: a dot, and the same name.
    const trigger = page.locator('[data-sidebar="trigger"]');
    const dot = page.locator('[data-slot="inbox-nav-dot"]');
    await expect(dot).toHaveCount(1);
    await expect(dot).toBeHidden();
    await trigger.click();
    await expect(dot).toBeVisible();
    await expect(inboxLink).toHaveAccessibleName("Inbox 2 waiting");
    // Expand again so the cookie does not leak into later tests.
    await trigger.click();
    await expect(dot).toBeHidden();

    await page.goto(localized(routes.index, "ar"));
    await expect(inboxLink).toHaveAccessibleName(
      "صندوق الوارد محادثتان بانتظار الرد",
    );
    await expectHealthy(page, health);
  });
});

for (const width of [1440, 390]) {
  test(`${width}px: the top bar names the workspace and switches to another`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const health = watchPageHealth(page);
    await withWorkspace(page, async ({ name, routes }) => {
      await gotoWorkspace(page, routes.index);
      const switcher = page
        .locator("header")
        .getByRole("button", { name: `Switch workspace: ${name}` });
      const label = switcher.getByText(name, { exact: true });
      await expect(label).toBeVisible();
      // On one line at every width; one too long for it ends in dots.
      // A cut line counts as two boxes at one height, so heights are counted.
      const lines = await label.evaluate((text) => {
        const range = document.createRange();
        range.selectNodeContents(text);
        return new Set([...range.getClientRects()].map((box) => box.top)).size;
      });
      expect(lines, "the name is on one line").toBe(1);
      await expect(label).toHaveCSS("text-overflow", "ellipsis");
      await expect(switcher.locator('[data-slot="avatar"]')).toBeVisible();

      await switcher.click();
      const list = page.getByRole("listbox");
      // The list has the whole of it.
      const isWhole = await list
        .getByRole("option", { name })
        .getByText(name, { exact: true })
        .evaluate(
          (text) =>
            text.scrollWidth <= text.clientWidth &&
            text.scrollHeight <= text.clientHeight,
        );
      expect(isWhole, "the whole name shows in the list").toBe(true);
      await expect(list.getByRole("option", { name })).toHaveAttribute(
        "aria-current",
        "true",
      );
      await expect(
        list.getByRole("option", { name: "Create a workspace" }),
      ).toBeVisible();

      // By keyboard, to the page that lists them all.
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/en\/dashboard$/);
      // No workspace is open there: the page lists them, the bar does not.
      await expect(
        page.getByRole("heading", { level: 1, name: "Your workspaces" }),
      ).toBeVisible();
      await expect(
        page
          .locator("header")
          .getByRole("button", { name: /^(Choose a|Switch) workspace/ }),
      ).toHaveCount(0);
      await expectHealthy(page, health);
    });
  });
}

test("skip link is the first tab stop and moves focus to the main region", async ({
  page,
}) => {
  await withWorkspace(page, async ({ routes }) => {
    await gotoWorkspace(page, routes.index);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
  });
});

test("command palette opens with the shortcut, finds an agent and navigates to Inbox", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, async ({ routes, agentName }) => {
    // Agents are only requested once the palette opens: listen from before
    // the page loads so an eager fetch would be caught.
    const agentRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/organizations\/[^/]+\/agents$/.test(request.url())) {
        agentRequests.push(request.url());
      }
    });
    await gotoWorkspace(page, routes.index);
    expect(agentRequests).toHaveLength(0);

    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeFocused();

    // Agent by name.
    await dialog.getByRole("combobox").fill(agentName);
    await expect(dialog.getByRole("option", { name: agentName })).toBeVisible();
    expect(agentRequests.length).toBeGreaterThan(0);

    // Page by keyboard.
    await dialog.getByRole("combobox").fill("inbox");
    await expect(dialog.getByRole("option", { name: "Inbox" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/en${routes.inbox.index}$`));
    await expect(dialog).toBeHidden();
    await expectHealthy(page, health);
  });
});

test("command palette closes on Escape and returns focus to the search button", async ({
  page,
}) => {
  await withWorkspace(page, async ({ routes }) => {
    await gotoWorkspace(page, routes.index);
    const button = page.getByRole("button", { name: "Search", exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  });
});

test("collapsed sidebar survives a reload without hydration errors", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, async ({ routes }) => {
    await gotoWorkspace(page, routes.index);
    const sidebar = page.locator('[data-slot="sidebar"][data-state]');
    await expect(sidebar).toHaveAttribute("data-state", "expanded");

    await page.locator('[data-sidebar="trigger"]').click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");

    health.resetDocumentLoads();
    // Same settle as gotoWorkspace: the set-active round trip refreshes the
    // tree after load and would swallow a click that lands before it.
    const settled = page
      .waitForResponse((response) => response.url().includes("set-active"), {
        timeout: 5_000,
      })
      .catch(() => undefined);
    await page.reload();
    await settled;
    await page.waitForLoadState("networkidle");
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    expect(health.documentLoads()).toBe(1);

    // Expand again so the cookie does not leak into later tests.
    await page.locator('[data-sidebar="trigger"]').click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expectHealthy(page, health);
  });
});

test.describe("mobile (375px)", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the sidebar is a sheet that traps focus and returns it on close", async ({
    page,
  }) => {
    await withWorkspace(page, async ({ routes }) => {
      await gotoWorkspace(page, routes.index);
      const trigger = page.locator('[data-sidebar="trigger"]');
      const box = await trigger.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);

      await trigger.click();
      const sheet = page.getByRole("dialog");
      await expect(sheet.getByRole("link", { name: "Inbox" })).toBeVisible();
      // Where focus is, for the assertions below: inside the open sheet
      // (not one of the trap's focus guards), plus a readable description.
      const focusState = () =>
        page.evaluate(() => {
          const element = document.activeElement;
          // The open one: Home keeps its closed "Ask a question" sheet.
          const dialog = document.querySelector('[role="dialog"][data-open]');
          const label =
            element?.getAttribute("aria-label") ??
            element?.textContent?.trim().slice(0, 30) ??
            "";
          return {
            inside:
              !!element &&
              !!dialog &&
              dialog.contains(element) &&
              !element.hasAttribute("data-base-ui-focus-guard"),
            name: `${element?.tagName.toLowerCase() ?? "none"}${
              element?.getAttribute("data-slot")
                ? `[${element.getAttribute("data-slot")}]`
                : ""
            } "${label}"`,
          };
        });
      const path: string[] = [];
      // Focus must be on an element inside the open sheet. The wait covers
      // two hand-offs that happen on a later frame: the sheet moving focus
      // in once it opens, and the trap's edge guard moving focus to the other
      // end (WebKit's frame came after the next key press: Safari CI run
      // 46349853554, guard > body > skip link). It ends inside the sheet or
      // fails, so a broken trap cannot pass.
      const expectFocusInSheet = async (step: string) => {
        let last = "";
        await expect
          .poll(
            async () => {
              const state = await focusState();
              last = state.name;
              return state.inside;
            },
            {
              message: `focus inside the sheet after ${step} (path so far: ${path.join(" > ") || "none"})`,
            },
          )
          .toBe(true);
        path.push(`${step}: ${last}`);
      };

      await expectFocusInSheet("open");
      // Forward past the end and back past the start: both wrap in the sheet.
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press("Tab");
        await expectFocusInSheet(`Tab ${i + 1}`);
      }
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Shift+Tab");
        await expectFocusInSheet(`Shift+Tab ${i + 1}`);
      }

      // A focused menu item may own a tooltip that takes the first Escape.
      await expect(async () => {
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden({ timeout: 500 });
      }).toPass({ timeout: 5_000 });
      await expect(trigger).toBeFocused();
    });
  });
});

test("user menu holds account, language, theme, help and sign out", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, async ({ routes }) => {
    await gotoWorkspace(page, routes.index);
    await page.locator(USER_MENU).last().click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Account settings", exact: true }),
    ).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "Help center" }),
    ).toHaveAttribute("href", /\/docs$/);
    await expect(
      menu.getByRole("menuitem", { name: "Help and contact" }),
    ).toHaveAttribute("href", /\/contact$/);
    await expect(menu.getByRole("menuitem", { name: "Log out" })).toBeVisible();

    // Theme: dark.
    await menu.getByRole("menuitem", { name: "Theme" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Language: Arabic keeps the page and swaps the URL prefix.
    await page.locator(USER_MENU).last().click();
    await page.getByRole("menuitem", { name: "Language" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitemradio", { name: "العربية" }).click();
    await expect(page).toHaveURL(new RegExp(`/ar${routes.index}$`));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expectHealthy(page, health);
  });
});
