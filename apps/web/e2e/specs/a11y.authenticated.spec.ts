import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { adminStatePath } from "../constants";
import {
  checkRoute,
  findKeyboardIssues,
  ROUTE_WALK_TIMEOUT,
  openRoute,
  pinTheme,
} from "../helpers/a11y";
import {
  removeDemoBot,
  renameWorkspace,
  seedContactConversation,
  seededContactId,
  seedHelpArticle,
  seedOrganizationId,
  seedReadyDemoBot,
} from "../helpers/database";
import {
  checkReducedMotion,
  checkReflow,
  recordMotion,
  tokenBaseline,
  UX_VIEWPORTS,
} from "../helpers/ux-gates";
import { withWorkspace, type E2eWorkspace } from "../helpers/workspace";
import {
  adminRoutes,
  dashboardRoutes,
  MATRIX_LOCALES,
  MATRIX_THEMES,
  MATRIX_VIEWPORTS,
  visitorRoutes,
  type MatrixRoute,
} from "../routes";

interface RouteSuite {
  /** Names the tests. */
  subject: string;
  checkLatin: boolean;
  /** Token drift baseline prefix; none when every route skips tokens. */
  baseline?: string;
  /** A session other than the project's signed-in user. */
  storageState?: string;
  /** Seeds, runs, then removes what it seeded. */
  withRoutes: (
    page: Page,
    label: string,
    run: (routes: readonly MatrixRoute[]) => Promise<void>,
  ) => Promise<void>;
}

const SUITES: readonly RouteSuite[] = [
  {
    subject: "dashboard routes",
    checkLatin: true,
    baseline: "dashboard",
    withRoutes: (page, label, run) =>
      withWorkspace(
        page,
        label,
        async (workspace) => run(await seedRoutes(page, workspace)),
        { hasFixedNames: true },
      ),
  },
  {
    subject: "visitor routes",
    checkLatin: true,
    withRoutes: (page, label, run) =>
      withWorkspace(
        page,
        label,
        (workspace) => withVisitorRoutes(page, workspace, run),
        { hasFixedNames: true },
      ),
  },
  {
    subject: "admin routes",
    // Admin tables list other tests' users, workspaces and store addresses,
    // none of it marked as user data: a Latin check here would read that.
    checkLatin: false,
    storageState: adminStatePath,
    withRoutes: async (page, _label, run) => {
      const response = await page.request.get("/api/auth/get-session");
      const { user } = z
        .object({ user: z.object({ id: z.string() }) })
        .parse(await response.json());
      await run(
        adminRoutes({
          userId: user.id,
          organizationId: await seedOrganizationId(),
        }),
      );
    },
  },
];

/** Registers the tests of one suite under its session. */
const forEachSuite = (register: (suite: RouteSuite) => void) => {
  for (const suite of SUITES) {
    test.describe(() => {
      if (suite.storageState) {
        test.use({ storageState: suite.storageState });
      }
      register(suite);
    });
  }
};

// Route matrix (#96): every signed-in and seeded route x locale x theme x
// viewport, with no horizontal overflow and a screenshot per page in the
// report. Focus traps of the dashboard sheet and command palette:
// shell.authenticated.spec.ts.
for (const { locale, dir } of MATRIX_LOCALES) {
  for (const theme of MATRIX_THEMES) {
    for (const viewport of MATRIX_VIEWPORTS) {
      test.describe(`${locale} ${theme} ${viewport.name}px`, () => {
        test.use({
          viewport: { width: viewport.width, height: viewport.height },
        });

        forEachSuite(({ subject, checkLatin, baseline, withRoutes }) => {
          test(`${subject} fit the viewport`, async ({ page }, testInfo) => {
            await pinTheme(page, theme);
            await withRoutes(page, "a11y", async (routes) => {
              test.setTimeout(routes.length * 30_000);
              const tokens = baseline
                ? tokenBaseline(
                    testInfo,
                    `${baseline}-${locale}-${theme}-${viewport.name}`,
                  )
                : undefined;
              try {
                for (const route of routes) {
                  await test.step(route.name, () =>
                    checkRoute(page, testInfo, {
                      locale,
                      dir,
                      theme,
                      viewport: viewport.name,
                      route,
                      checkLatin,
                      tokens,
                    }),
                  );
                }
              } finally {
                tokens?.save();
              }
            });
          });
        });
      });
    }
  }
}

// Reflow and reduced motion (#357): every route at 320 px and 200 %
// zoom with no clipping, and with no movement under reduced motion.
for (const { locale } of MATRIX_LOCALES) {
  for (const viewport of UX_VIEWPORTS) {
    test.describe(`${locale} ux ${viewport.name}`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        contextOptions: { reducedMotion: "reduce" },
      });

      forEachSuite(({ subject, withRoutes }) => {
        test(`${subject} reflow and stay still`, async ({ page }) => {
          await page.addInitScript(recordMotion);
          await withRoutes(page, "ux", async (routes) => {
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
    });
  }
}

// Keyboard pass (#946): Tab through every one of those pages, both languages and
// widths (#142).
for (const { locale } of MATRIX_LOCALES) {
  for (const { name, width, height } of MATRIX_VIEWPORTS) {
    forEachSuite(({ subject, withRoutes }) => {
      test(`${locale} ${name}px ${subject}: every Tab stop shows focus, no trap`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await withRoutes(page, "keyboard", async (routes) => {
          test.setTimeout(routes.length * ROUTE_WALK_TIMEOUT);
          for (const route of routes) {
            await test.step(
              route.name,
              async () => {
                const label = `${locale}-${name}-${route.name}`;
                await openRoute(page, route, locale, label);
                expect
                  .soft(
                    await findKeyboardIssues(page, route.minTabStops),
                    `${label} (${page.url()})`,
                  )
                  .toEqual([]);
              },
              { timeout: ROUTE_WALK_TIMEOUT },
            );
          }
        });
      });
    });
  }
}

const HELP_ARTICLE = {
  slug: "returns",
  title: "كيف أسترجع طلبي؟",
  body: "يمكنك طلب الاسترجاع خلال 14 يومًا.\n\n## خطوات الاسترجاع\n\n1. افتح تفاصيل الطلب.\n2. اختر المنتجات وأرسل الطلب.",
};

/**
 * Seeds a published help article and a ready demo link, then runs signed out,
 * as visitors see them. The session comes back for the workspace's removal.
 */
const withVisitorRoutes = async (
  page: Page,
  workspace: E2eWorkspace,
  run: (routes: readonly MatrixRoute[]) => Promise<void>,
) => {
  // Published, so the help center links to its chat.
  await publishAgent(page, workspace);
  await renameWorkspace(workspace.id, "متجر الاختبار");
  await seedHelpArticle(
    workspace.id,
    workspace.agentId,
    HELP_ARTICLE.slug,
    HELP_ARTICLE.title,
    HELP_ARTICLE.body,
    true,
  );
  const demoToken = await seedReadyDemoBot();
  const cookies = await page.context().cookies();
  try {
    await page.context().clearCookies();
    await run(
      visitorRoutes({
        slug: workspace.slug,
        articleSlug: HELP_ARTICLE.slug,
        demoToken,
      }),
    );
  } finally {
    await page.context().addCookies(cookies);
    await removeDemoBot(demoToken);
  }
};

const publishAgent = async (page: Page, workspace: E2eWorkspace) => {
  const published = await page.request.post(
    `/api/organizations/${workspace.id}/agents/${workspace.agentId}/releases`,
    {
      data: {},
      headers: { origin: new URL(page.url()).origin },
    },
  );
  expect(published.ok()).toBe(true);
};

/**
 * Publishes the workspace agent (so its public chat page renders) and seeds
 * one inbox conversation, then returns the dashboard routes.
 */
const seedRoutes = async (page: Page, workspace: E2eWorkspace) => {
  await publishAgent(page, workspace);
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
