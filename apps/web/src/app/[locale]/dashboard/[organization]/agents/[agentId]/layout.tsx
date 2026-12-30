import { cookies } from "next/headers";
import { Suspense } from "react";

import { getSession } from "~/lib/auth/server";
import { AgentNavSkeleton } from "~/modules/agents/components/agent-nav-skeleton";
import { AgentWorkspace } from "~/modules/agents/components/agent-workspace";
import { readTestDock, testDockCookie } from "~/modules/agents/lib/test-dock";
import { SegmentErrorBoundary } from "~/modules/common/states/segment-error-boundary";

interface AgentLayoutProps {
  readonly children: React.ReactNode;
  readonly params: Promise<{ agentId: string }>;
}

/**
 * The agent's header and its test chat live in the layout, so both stay in
 * place while the pages below change. Next puts `loading.tsx` and `error.tsx`
 * around `children` only, so the layout wraps its own shell itself.
 */
export default function AgentLayout(props: AgentLayoutProps) {
  return (
    <SegmentErrorBoundary>
      <Suspense fallback={<AgentNavSkeleton />}>
        <AgentShell {...props} />
      </Suspense>
    </SegmentErrorBoundary>
  );
}

/**
 * Whether the test chat stays open is read from the user's cookie here, so
 * the server keeps its place on the first paint and nothing moves.
 */
async function AgentShell({ children, params }: AgentLayoutProps) {
  const { agentId } = await params;
  const session = await getSession();
  const name = testDockCookie(session?.user.id ?? "anonymous");
  const store = await cookies();
  return (
    <AgentWorkspace
      agentId={agentId}
      defaultTestOpen={readTestDock(store.get(name)?.value)}
      testCookieName={name}
    >
      {children}
    </AgentWorkspace>
  );
}
