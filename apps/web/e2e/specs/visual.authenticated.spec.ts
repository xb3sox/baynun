import { expect, test } from "@playwright/test";

import { seedContactConversation, seededContactId } from "../helpers/database";
import {
  chromeOnly,
  expectScreen,
  VISUAL_LOCALES,
  VISUAL_THEMES,
  VISUAL_VIEWPORTS,
} from "../helpers/visual";
import { withWorkspace } from "../helpers/workspace";
import { dashboardRoutes } from "../routes";

// Visual regression (#357): the signed-in key screens of a fresh workspace
// against their baselines. Update a baseline only in an owner-approved PR.

// A pixel diff is deterministic and toHaveScreenshot already waits for a
// stable frame: retrying only triples the run and can push the job past its
// timeout before the *-actual.png artifact is uploaded.
test.describe.configure({ retries: 0 });

// Chrome sometimes froze here while recording video (#1018). A failure still
// saves the expected, actual and diff images.
test.use({ video: "off" });

const KEY_SCREENS = new Set([
  "workspace-home",
  "inbox",
  "inbox-conversation",
  "agents",
  "agent",
  "agent-knowledge",
  "leads",
  "settings",
  "chat-workspace",
]);

for (const locale of VISUAL_LOCALES) {
  for (const theme of VISUAL_THEMES) {
    for (const viewport of VISUAL_VIEWPORTS) {
      test.describe(`visual ${locale} ${theme} ${viewport.name}px`, () => {
        test.use({
          viewport: { width: viewport.width, height: viewport.height },
        });

        test("key dashboard screens match their baselines", async ({
          page,
        }, testInfo) => {
          test.skip(!chromeOnly(testInfo), "Chrome baselines only");
          await withWorkspace(
            page,
            "visual",
            async (workspace) => {
              const origin = new URL(page.url()).origin;
              const published = await page.request.post(
                `/api/organizations/${workspace.id}/agents/${workspace.agentId}/releases`,
                { data: {}, headers: { origin } },
              );
              expect(published.ok()).toBe(true);
              const conversationId = await seedContactConversation({
                workspaceId: workspace.id,
                agentId: workspace.agentId,
                name: "سارة أحمد",
                phone: "+966500000000",
                email: "sara@baynun.test",
              });
              const runId = workspace.slug.replace("e2e-visual-", "");
              const screens = dashboardRoutes({
                ...workspace,
                conversationId,
                contactId: seededContactId(conversationId),
              }).filter((route) => KEY_SCREENS.has(route.name));
              // A renamed route must fail here, not silently drop its screen.
              expect(screens.map((route) => route.name).sort()).toEqual(
                [...KEY_SCREENS].sort(),
              );
              test.setTimeout(screens.length * 20_000);
              for (const route of screens) {
                await test.step(route.name, () =>
                  expectScreen(page, {
                    locale,
                    theme,
                    viewport: viewport.name,
                    route,
                    runId,
                  }),
                );
              }
            },
            { hasFixedNames: true },
          );
        });
      });
    }
  }
}
