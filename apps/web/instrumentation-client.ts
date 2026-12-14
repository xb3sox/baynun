import "./src/lib/zod-jitless";

// PostHog monitoring starts only after measurement consent (lib/providers/analytics.tsx).
export { onRouterTransitionStart } from "@workspace/monitoring-web";
