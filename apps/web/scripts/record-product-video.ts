import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { setTimeout as hold } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { localized } from "../e2e/constants";
import { translator } from "../e2e/helpers/translations";
import { LoginPage } from "../e2e/pages/login.page";
import { pathsConfig } from "../src/config/paths";

// Capture raw takes only. Login and storage state never go to disk.
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
for (const path of ["../../../.env", "../.env.local"]) {
  if (!existsSync(here(path)))
    throw new Error("Missing local environment files");
}

const config = z
  .object({
    AI_CHAT_PROVIDER: z.literal("offline"),
    AI_EMBEDDING_PROVIDER: z.literal("offline"),
    VIDEO_SITE: z.url({ protocol: /^https$/ }).refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password && !url.search && !url.hash;
    }),
    VIDEO_LAYOUT: z.enum(["wide", "portrait"]).default("wide"),
    SEED_EMAIL: z.email().default("me@baynun.test"),
    SEED_PASSWORD: z.string().min(1),
  })
  .parse(process.env);

const t = translator("ar");
const routes = pathsConfig.dashboard.organization("baynun-demo");
const baseURL = "http://localhost:3000";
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

    await open(`${routes.agents.knowledge(id)}?add=website`);
    await page
      .getByLabel(t("agents.sources.website.label"))
      .fill(config.VIDEO_SITE);
    await hold(1800);
    await button("agents.sources.website.submit").click();
    await button("agents.sources.website.another").waitFor({
      timeout: 180_000,
    });
    await hold(2000);

    await open(routes.agents.detail(id));
    const composer = page.getByRole("textbox", {
      name: t("agents.messageLabel"),
    });
    await composer.fill("كم يستغرق التوصيل إلى جدة؟");
    await hold(1600);
    await composer.press("Enter");
    const citation = page.getByRole("button", { name: /\[1\]/ }).first();
    await citation.waitFor({ timeout: 30_000 });
    await hold(3200);
    await citation.click();
    await expect(page.locator("blockquote:visible").first()).toContainText(
      "جدة",
    );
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
