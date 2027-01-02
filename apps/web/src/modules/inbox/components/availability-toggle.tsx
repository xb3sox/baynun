"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Label } from "@workspace/ui-web/label";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { useErrorMessage } from "../lib/use-inbox-mutations";

export interface Availability {
  isOnline: boolean;
  isPending: boolean;
  setOnline: (online: boolean) => void;
}

/**
 * The signed-in member's own availability (issue #478): only available
 * members get conversations auto-assigned in their teams. Null until the
 * workspace has teams, since nothing is routed before that.
 */
export function useAvailability(
  organizationId: string,
  currentUserId: string | undefined,
): Availability | null {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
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
  return {
    isOnline: setAvailability.isPending
      ? setAvailability.variables.online
      : me.online,
    isPending: setAvailability.isPending,
    setOnline: (online) => setAvailability.mutate({ organizationId, online }),
  };
}

/** The switch in the list's title row; a phone has it in the "..." menu. */
export function AvailabilityToggle({
  availability: { isOnline, isPending, setOnline },
}: {
  availability: Availability;
}) {
  const { t } = useTranslation("dashboard");
  const switchId = useId();
  return (
    <div
      className="flex shrink-0 items-center gap-2 pe-1 max-md:hidden"
      title={t("inbox.teams.available")}
    >
      <Label
        htmlFor={switchId}
        className="text-muted-foreground text-xs font-normal"
      >
        {t("inbox.teams.on")}
      </Label>
      <Switch
        id={switchId}
        size="sm"
        checked={isOnline}
        disabled={isPending}
        onCheckedChange={setOnline}
      />
    </div>
  );
}
