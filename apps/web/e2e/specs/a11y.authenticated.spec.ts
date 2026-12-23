import { expect, test, type Page } from "@playwright/test";

import {
  checkRoute,
  findKeyboardIssues,
  ROUTE_WALK_TIMEOUT,
  openRoute,
  pinTheme,
} from "../helpers/a11y";
import { seedContactConversation, seededContactId } from "../helpers/database";
import {
  checkReducedMotion,
  checkReflow,
  recordMotion,
  tokenBaseline,
  UX_VIEWPORTS,
} from "../helpers/ux-gates";
import { withWorkspace, type E2eWorkspace } from "../helpers/workspace";
import {
  dashboardRoutes,
  MATRIX_LOCALES,
  MATRIX_THEMES,
  MATRIX_VIEWPORTS,
} from "../routes";

// Route matrix (#96): every dashboard route x locale x theme x viewport, with
// no horizontal overflow and a screenshot per page in the report. Focus traps
// of the dashboard sheet and command palette: shell.authenticated.spec.ts.

for (const { locale, dir } of MATRIX_LOCALES) {
  for (const theme of MATRIX_THEMES) {
    for (const viewport of MATRIX_VIEWPORTS) {
      test.describe(`${locale} ${theme} ${viewport.name}px`, () => {
        test.use({
          viewport: { width: viewport.width, height: viewport.height },
        });

        test("dashboard routes fit the viewport", async ({
          page,
        }, testInfo) => {
          await pinTheme(page, theme);
          await withWorkspace(page, "a11y", async (workspace) => {
            const routes = await seedRoutes(page, workspace);
            test.setTimeout(routes.length * 30_000);
            const tokens = tokenBaseline(
              testInfo,
              `dashboard-${locale}-${theme}-${viewport.name}`,
            );
            try {
              for (const route of routes) {
                await test.step(route.name, () =>
                  checkRoute(page, testInfo, {
                    locale,
                    dir,
                    theme,
                    viewport: viewport.name,
                    route,
                    checkLatin: true,
                    tokens,
                  }),
                );
              }
            } finally {
              tokens.save();
            }
          });
        });
      });
    }
  }
}

// Reflow and reduced motion (#357): every dashboard route at 320 px and 200 %
// zoom with no clipping, and with no movement under reduced motion.
for (const { locale } of MATRIX_LOCALES) {
  for (const viewport of UX_VIEWPORTS) {
    test.describe(`${locale} ux ${viewport.name}`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        contextOptions: { reducedMotion: "reduce" },
      });

      test("dashboard routes reflow and stay still", async ({ page }) => {
        await page.addInitScript(recordMotion);
        await withWorkspace(page, "ux", async (workspace) => {
          const routes = await seedRoutes(page, workspace);
          test.setTimeout(routes.length * 30_000);
          for (const route of routes) {
            await test.step(route.name, async () => {
              const label = `${locale}-${viewport.name}-${route.name}`;
              await openRoute(page, route, locale, label);
              if (viewport.reflow) await checkReflow(page, label);
              if (viewport.motion) await checkReducedMotion(page, label);
            });
          }
        });
      });
    });
  }
}

// Keyboard pass (#946): Tab through every dashboard page, both languages and
// widths (#142).
for (const { locale } of MATRIX_LOCALES) {
  for (const { name, width, height } of MATRIX_VIEWPORTS) {
    test(`${locale} ${name}px dashboard routes: every Tab stop shows focus, no trap`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await withWorkspace(page, "keyboard", async (workspace) => {
        const routes = await seedRoutes(page, workspace);
        test.setTimeout(routes.length * ROUTE_WALK_TIMEOUT);
        for (const route of routes) {
          await test.step(
            route.name,
            async () => {
              const label = `${locale}-${name}-${route.name}`;
              await openRoute(page, route, locale, label);
              expect
                .soft(
                  await findKeyboardIssues(page),
                  `${label} (${page.url()})`,
                )
                .toEqual([]);
            },
            { timeout: ROUTE_WALK_TIMEOUT },
          );
        }
      });
    });
  }
}

/**
 * Publishes the workspace agent (so its public chat page renders) and seeds
 * one inbox conversation, then returns the dashboard routes.
 */
const seedRoutes = async (page: Page, workspace: E2eWorkspace) => {
  const published = await page.request.post(
    `/api/organizations/${workspace.id}/agents/${workspace.agentId}/releases`,
    {
      data: {},
      headers: { origin: new URL(page.url()).origin },
    },
  );
  expect(published.ok()).toBe(true);
  const conversationId = await seedContactConversation({
    workspaceId: workspace.id,
    agentId: workspace.agentId,
    name: "سارة أحمد",
    phone: "+966500000000",
    email: "sara@baynun.test",
  });
  return dashboardRoutes({
    ...workspace,
    conversationId,
    contactId: seededContactId(conversationId),
  });
};
