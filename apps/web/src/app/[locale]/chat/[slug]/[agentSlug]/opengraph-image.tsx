import { renderHostedAgentOgImage } from "~/lib/og-image";
import { getHostedAgent } from "~/modules/agents/lib/get-hosted-agent";

// Literals on purpose: Next reads these statically. Keep in sync with OG_IMAGE_SIZE.
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string; agentSlug: string }>;
}) {
  const { locale, slug, agentSlug } = await params;
  const agent = await getHostedAgent(slug, agentSlug, locale);
  return renderHostedAgentOgImage(locale, agent?.name);
}
