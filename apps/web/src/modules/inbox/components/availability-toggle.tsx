"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Label } from "@workspace/ui-web/label";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { useErrorMessage } from "../lib/use-inbox-mutations";

/**
 * The signed-in member's own availability (issue #478): only available
 * members get conversations auto-assigned in their teams. Shown once the
 * workspace has teams, since nothing is routed before that.
 */
export function AvailabilityToggle({
  organizationId,
  currentUserId,
}: {
  organizationId: string;
  currentUserId: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const switchId = useId();
  const teamsQuery = useQuery(inbox.queries.teams(organizationId));
  const me = teamsQuery.data?.staff.find((s) => s.userId === currentUserId);
  const setAvailability = useMutation({
    ...inbox.mutations.setAvailability,
    onSuccess: async ({ online }) => {
      await queryClient.invalidateQueries({
        queryKey: inbox.queries.teams(organizationId).queryKey,
      });
      toast.add({
        title: t(
          online ? "inbox.teams.availableOn" : "inbox.teams.availableOff",
        ),
        type: "success",
      });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  if (!me || (teamsQuery.data?.teams.length ?? 0) === 0) return null;
  const online = setAvailability.isPending
    ? setAvailability.variables.online
    : me.online;

  return (
    <div className="flex items-center gap-2 px-1">
      <Switch
        id={switchId}
        size="sm"
        checked={online}
        disabled={setAvailability.isPending}
        onCheckedChange={(next) =>
          setAvailability.mutate({ organizationId, online: next })
        }
      />
      <Label htmlFor={switchId} className="text-sm font-normal">
        {t("inbox.teams.available")}
      </Label>
    </div>
  );
}
