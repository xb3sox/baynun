"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import { decideInvocation, invocationsKey } from "./actions-api";

/** Confirms or rejects one waiting call. Confirming runs it at once. */
export function useDecideCall(orgId: string, agentId: string) {
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  return useMutation({
    mutationFn: ({
      id,
      decision,
    }: {
      id: string;
      decision: "approve" | "reject";
    }) => decideInvocation(orgId, agentId, id, decision),
    // The server records a failed run too, so the list is asked for again.
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: invocationsKey(orgId, agentId),
      }),
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
  });
}
