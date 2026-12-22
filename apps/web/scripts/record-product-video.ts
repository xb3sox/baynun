import { chromium, expect } from "@playwright/test";
import { setTimeout as hold } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { localized } from "../e2e/constants";
import { fillWhenHydrated } from "../e2e/helpers/hydration";
import { translator } from "../e2e/helpers/translations";
import { LoginPage } from "../e2e/pages/login.page";
import { pathsConfig } from "../src/config/paths";

// Capture raw takes only. Login and storage state never go to disk.
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const config = z
  .object({
    AI_CHAT_PROVIDER: z.literal("offline"),
    AI_EMBEDDING_PROVIDER: z.literal("offline"),
    PORT: z
      .string()
      .regex(/^\d{1,5}$/)
      .default("3000")
      .transform(Number)
      .pipe(z.int().min(1).max(65535)),
    VIDEO_LAYOUT: z.enum(["wide", "portrait"]).default("wide"),
    SEED_EMAIL: z.email().default("me@baynun.test"),
    SEED_PASSWORD: z.string().min(1),
  })
  .parse(process.env);

const t = translator("ar");
const routes = pathsConfig.dashboard.organization("baynun-demo");
const baseURL = `http://localhost:${config.PORT}`;
const policy = "سياسة التوصيل";
const sentence = "يستغرق التوصيل إلى جدة من يومين إلى ثلاثة أيام عمل.";
const size =
  config.VIDEO_LAYOUT === "wide"
    ? { width: 1440, height: 810 }
    : { width: 432, height: 768 };
const dir = here(
  `../.playwright/product-video/${config.VIDEO_LAYOUT}/${Date.now()}/`,
);
const browser = await chromium.launch();
try {
  const login = await browser.newPage({ baseURL });
  const form = new LoginPage(login);
  await form.goto();
  await form.signIn(
    config.SEED_EMAIL.replace("@", "+org-owner@"),
    config.SEED_PASSWORD,
  );
  await login.waitForURL("**/dashboard**");
  const storageState = await login.context().storageState();
  await login.close();

  const context = await browser.newContext({
    baseURL,
    storageState,
    locale: "ar-SA",
    colorScheme: "light",
    viewport: size,
    recordVideo: { dir, size },
  });
  const page = await context.newPage();
  const button = (key: string) =>
    page.getByRole("button", { name: t(key), exact: true });
  const open = async (path: string) => {
    await page.goto(localized(path, "ar"));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await hold(800);
  };

  try {
    await open(routes.agents.new);
    await page.getByLabel(t("agents.nameLabel")).fill("مساعد العطور");
    await page
      .getByRole("radio", { name: t("agents.create.language.ar") })
      .check();
    await hold(1600);
    await button("agents.create.start.submit").click();
    await page.waitForURL(/[?&]step=knowledge\b/);
    const id = z
      .string()
      .min(1)
      .parse(new URL(page.url()).searchParams.get("agent"));
    await hold(1200);

    await open(`${routes.agents.knowledge(id)}?add=text`);
    const sheet = page.getByRole("dialog", {
      name: t("agents.sources.sheet.title"),
    });
    const panel = sheet.getByRole("tabpanel");
    await panel.getByLabel(t("agents.sources.text.nameLabel")).fill(policy);
    await panel
      .getByLabel(t("agents.sources.text.contentLabel"))
      .fill(sentence);
    await hold(1800);
    await panel
      .getByRole("button", { name: t("agents.sources.text.submit") })
      .click();
    await expect(sheet).toBeHidden({ timeout: 180_000 });
    const source = page.getByRole("listitem").filter({ hasText: policy });
    await expect(
      source.getByText(t("agents.sources.status.ready"), { exact: true }),
    ).toBeVisible();
    await source.scrollIntoViewIfNeeded();
    await hold(2000);

    await open(routes.agents.detail(id));
    const composer = page.getByRole("textbox", {
      name: t("agents.messageLabel"),
    });
    await fillWhenHydrated(
      page,
      composer,
      "كم يستغرق التوصيل إلى جدة؟",
      button("agents.sendMessage"),
    );
    await hold(1600);
    await composer.press("Enter");
    const citation = page
      .getByRole("button", { name: /\[1\]/ })
      .filter({ hasText: policy });
    await citation.waitFor({ timeout: 30_000 });
    await expect(
      page
        .locator('[data-slot="message-scroller-item"]')
        .filter({ has: citation }),
    ).toContainText(sentence);
    await hold(3200);
    await citation.click();
    const quote = page.locator("blockquote:visible");
    await expect(quote).toHaveText(sentence);
    await quote.scrollIntoViewIfNeeded();
    await hold(4000);

    // The playground is private. Switch to the demo store's waiting visitor.
    await open(routes.inbox.conversation("demo_conv_c07"));
    await expect(page.getByText(/العود المعتق سوبر نفد/).first()).toBeVisible();
    await hold(2200);
    await button("inbox.actions.takeover").click();
    await expect(page.getByText(t("inbox.actionDone.takeover"))).toBeVisible();
    const reply = "أهلًا، سأتحقق من موعد وصول العود وأرد عليك اليوم.";
    await page.getByLabel(t("inbox.composer.replyLabel")).fill(reply);
    await hold(1600);
    await button("inbox.composer.send").click();
    await expect(page.getByText(reply, { exact: true }).first()).toBeVisible();
    await hold(3200);
  } finally {
    await context.close();
  }
  console.log(await page.video()?.path());
} finally {
  await browser.close();
}
