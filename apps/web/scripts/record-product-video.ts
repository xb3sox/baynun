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
    VIDEO_THEME: z.enum(["light", "dark"]).default("light"),
    SEED_EMAIL: z.email().default("me@baynun.test"),
    SEED_PASSWORD: z.string().min(1),
  })
  .parse(process.env);

const t = translator("ar");
const routes = pathsConfig.dashboard.organization("baynun-demo");
const baseURL = `http://localhost:${config.PORT}`;
const policy = "سياسة التوصيل";
const sentence = "يستغرق التوصيل إلى جدة من يومين إلى ثلاثة أيام عمل.";
// Use a daytime browser time zone for overnight captures. Keep the real clock.
const utcHour = new Date().getUTCHours();
const timezoneId =
  utcHour < 5 ? "Asia/Tokyo" : utcHour < 15 ? "Asia/Riyadh" : "America/Phoenix";
const size =
  config.VIDEO_LAYOUT === "wide"
    ? { width: 1440, height: 810 }
    : { width: 432, height: 768 };
const dir = here(
  `../.playwright/product-video/${config.VIDEO_LAYOUT}/${Date.now()}/`,
);
// Portrait is captured at 1080 x 1920: the browser-wide scale keeps the phone
// layout, while a context-level scale would leave the video at CSS pixels.
const scale = config.VIDEO_LAYOUT === "portrait" ? 2.5 : 1;
const browser = await chromium.launch({
  args: [`--force-device-scale-factor=${scale}`],
});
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
    timezoneId,
    colorScheme: config.VIDEO_THEME,
    viewport: size,
    recordVideo: {
      dir,
      size: { width: size.width * scale, height: size.height * scale },
    },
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
  };

  try {
    await open(routes.agents.new);
    const name = page.getByLabel(t("agents.nameLabel"));
    await name.waitFor();
    await hold(900);
    await name.fill("مساعد العطور");
    await page
      .getByRole("radio", { name: t("agents.create.language.ar") })
      .check();
    await name.blur();
    await name.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(name).toBeInViewport({ ratio: 1 });
    await hold(1900);
    const create = button("agents.create.start.submit");
    await create.scrollIntoViewIfNeeded();
    await expect(create).toBeEnabled();
    await hold(1400);
    await create.click();
    await page.waitForURL(/[?&]step=knowledge\b/);
    const textTab = t("agents.create.knowledge.textTab");
    await page.getByRole("tab", { name: textTab }).click();
    const id = z
      .string()
      .min(1)
      .parse(new URL(page.url()).searchParams.get("agent"));
    const panel = page.getByRole("tabpanel", { name: textTab });
    await panel.getByLabel(t("agents.sources.text.nameLabel")).fill(policy);
    const content = panel.getByLabel(t("agents.sources.text.contentLabel"));
    await content.fill(sentence);
    await content.blur();
    await panel.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await hold(2400);
    await button("agents.sources.text.submit").click();
    await expect(content).toHaveValue("", { timeout: 180_000 });
    await open(routes.agents.knowledge(id));
    const source = page.getByRole("listitem").filter({ hasText: policy });
    await expect(
      source.getByText(t("agents.sources.status.ready"), { exact: true }),
    ).toBeVisible({ timeout: 180_000 });
    // The list re-renders when the source turns ready, so retry the scroll.
    await expect(async () => {
      await source.scrollIntoViewIfNeeded({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await hold(1400);

    await open(routes.agents.detail(id));
    const composer = page.getByRole("textbox", {
      name: t("agents.messageLabel"),
    });
    const send = button("agents.sendMessage");
    const group = page
      .locator('[data-slot="input-group"]')
      .filter({ has: composer });
    await group.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(group).toBeInViewport({ ratio: 1 });
    await fillWhenHydrated(page, composer, "كم يستغرق التوصيل إلى جدة؟", send);
    await composer.blur();
    await hold(1800);
    await send.click();
    const citation = page
      .getByRole("button", { name: /\[1\]/ })
      .filter({ hasText: policy });
    await citation.waitFor({ timeout: 30_000 });
    const answer = page
      .locator('[data-slot="message-scroller-item"]')
      .filter({ has: citation });
    await expect(answer).toContainText(sentence);
    await expect(answer).not.toContainText("Based on the available sources:");
    await expect(citation).toBeInViewport();
    await expect(group).toBeInViewport({ ratio: 1 });
    await hold(config.VIDEO_LAYOUT === "wide" ? 4600 : 3500);
    await citation.click();
    const quote = page.locator("blockquote:visible");
    await expect(quote).toHaveText(sentence);
    await quote.scrollIntoViewIfNeeded();
    await expect(quote).toBeInViewport({ ratio: 1 });
    await hold(config.VIDEO_LAYOUT === "wide" ? 900 : 3100);

    // The playground is private. Switch to the demo store's waiting visitor.
    await open(routes.inbox.conversation("demo_conv_c07"));
    const thread = page.getByRole("log", { name: t("inbox.thread.label") });
    const visitorAnswer = thread.getByText(/العود المعتق سوبر نفد/);
    const visitorQuestion = thread.getByText(/عود معتق سوبر، هو متوفر/);
    // The thread jumps to its newest message after loading, so scroll until the
    // question stays in view.
    await expect(async () => {
      await visitorQuestion.evaluate((el) => {
        // Leave room for the sender label and bubble under the thread header.
        el.style.scrollMarginTop = "64px";
        el.scrollIntoView({ block: "start" });
      });
      await hold(400);
      await expect(visitorQuestion).toBeInViewport({ ratio: 1, timeout: 500 });
    }).toPass({ timeout: 15_000 });
    await expect(visitorAnswer).toBeInViewport();
    await hold(2400);
    await button("inbox.actions.takeover").click();
    const toast = page
      .locator('[data-slot="toast"]')
      .filter({ hasText: t("inbox.actionDone.takeover") });
    await toast.locator('[data-slot="toast-close"]').click();
    await expect(toast).toBeHidden();
    const reply = "أهلًا، سأتحقق من موعد وصول العود وأرد عليك اليوم.";
    const replyField = page.getByLabel(t("inbox.composer.replyLabel"));
    await replyField.fill(reply);
    await replyField.blur();
    await hold(1600);
    await button("inbox.composer.send").click();
    const sent = thread.getByText(reply, { exact: true });
    await sent.scrollIntoViewIfNeeded();
    await expect(sent).toBeInViewport();
    await hold(3200);
  } finally {
    await context.close();
  }
  console.log(await page.video()?.path());
} finally {
  await browser.close();
}
