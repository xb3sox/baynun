"use client";

import { useFormStatus } from "react-dom";

import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

/** One place the agent can move to. Only the pressed one shows the wait. */
export const ClaimButton = ({
  workspaceId,
  children,
  ...props
}: Pick<React.ComponentProps<typeof Button>, "variant" | "children"> & {
  readonly workspaceId?: string;
}) => {
  const { pending, data } = useFormStatus();
  const isMoving =
    pending && (data.get("workspaceId") ?? undefined) === workspaceId;

  return (
    <Button
      {...props}
      type="submit"
      name={workspaceId ? "workspaceId" : undefined}
      value={workspaceId}
      disabled={pending}
      className="h-auto min-h-9 py-1.5 wrap-anywhere whitespace-normal max-md:min-h-11 pointer-coarse:min-h-11"
    >
      {isMoving ? <Spinner /> : null}
      {children}
    </Button>
  );
};
