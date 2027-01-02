"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarImage } from "@workspace/ui-web/avatar";
import { Badge } from "@workspace/ui-web/badge";

import { PersonAvatar } from "~/modules/common/records/person-avatar";

/** Their picture over their first letter, which shows until it has loaded. */
export function MemberAvatar({
  name,
  image,
  size,
  className,
}: {
  name: string;
  image: string | null | undefined;
  size?: React.ComponentProps<typeof PersonAvatar>["size"];
  className?: string;
}) {
  return (
    <span className={cn("relative shrink-0 rounded-full", className)}>
      <PersonAvatar name={name} size={size} />
      {image ? (
        <Avatar aria-hidden className="absolute inset-0 size-full">
          <AvatarImage src={image} alt="" />
        </Avatar>
      ) : null}
    </span>
  );
}

/** A member's name, marked when it is the person looking at the list. */
export function MemberName({ name, isMe }: { name: string; isMe: boolean }) {
  const { t } = useTranslation("common");
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      {/* In a box of its own, so every line starts where the page starts. */}
      <span className="min-w-0 font-medium">
        <bdi>{name}</bdi>
      </span>
      {isMe ? <Badge variant="outline">{t("you")}</Badge> : null}
    </span>
  );
}
