import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { config } from "@workspace/i18n";

import { getLocale } from "~/lib/i18n";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { HOSTED_CHAT_AGENT_HEADER } from "~/lib/security";
import { OG_IMAGE_SIZE } from "~/lib/seo";
import {
  HostedChatSkeleton,
  HostedChatView,
} from "~/modules/agents/components/hosted-chat-view";
import { getHostedAgent } from "~/modules/agents/lib/get-hosted-agent";
import { isAgentAllowedInFrame } from "~/modules/agents/lib/hosted-chat";
import {
  hostedChatLocaleRedirect,
  hostedChatTitle,
} from "~/modules/agents/lib/hosted-page";

import type { Metadata } from "next";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string; agentSlug: string }>;
}): Promise<Metadata> {
  const { locale, slug, agentSlug } = await params;
  const agent = await getHostedAgent(slug, agentSlug, locale);
  // Linked explicitly: file-based images under `[locale]` are not
  // auto-linked (see getShareImages).
  const path = [locale, "chat", slug, agentSlug]
    .map((s) => encodeURIComponent(s))
    .join("/");
  return getMetadata({
    title: agent ? hostedChatTitle(agent) : "common:support",
    description: "dashboard:agents.hostedEmpty",
    robots: "noindex",
    images: agent
      ? [
          {
            url: `${seoOptions.baseUrl.replace(/\/+$/, "")}/${path}/opengraph-image`,
            ...OG_IMAGE_SIZE,
            alt: agent.name,
          },
        ]
      : undefined,
  })({ params });
}

export default async function WorkspaceHostedAgentChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; agentSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug: workspaceSlug, agentSlug } = await params;

  // The page speaks the agent's language (and so takes its direction),
  // whatever the visitor's browser or cookie picked.
  const locale = await getLocale();
  const agent = await getHostedAgent(workspaceSlug, agentSlug, locale);
  const target = hostedChatLocaleRedirect({
    locale,
    agentLanguage: agent?.branding?.language,
    locales: config.locales,
    segments: [workspaceSlug, agentSlug],
    search: toSearch(await searchParams),
  });
  if (target) redirect(target);

  // Set by the proxy only (it drops any client-sent value).
  const frameAgentId =
    (await headers()).get(HOSTED_CHAT_AGENT_HEADER) ?? undefined;

  return (
    // One surface to the last pixel, also when a short screen has to scroll.
    <main className="bg-card before:bg-card isolate flex min-h-svh w-full flex-col pt-(--offline-height,0px) before:fixed before:inset-0 before:-z-10">
      <Suspense fallback={<HostedChatSkeleton />}>
        <HostedChatView
          key={agent?.id ?? agentSlug}
          initialAgent={
            agent && isAgentAllowedInFrame(frameAgentId, agent.id)
              ? agent
              : undefined
          }
          slug={agentSlug}
          workspaceSlug={workspaceSlug}
          frameAgentId={frameAgentId}
        />
      </Suspense>
    </main>
  );
}

function toSearch(
  searchParams: Record<string, string | string[] | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    for (const item of [value].flat()) {
      if (item !== undefined) query.append(key, item);
    }
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}
