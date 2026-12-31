"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { admin } from "~/modules/admin/lib/api";
import { CopyValue } from "~/modules/common/records/copy-value";
import { RowMenu } from "~/modules/common/records/row-menu";
import { MemberAvatar } from "~/modules/organization/members/member-name";

import { RecordHeader } from "../table/record";
import { LiftBan, BanUser } from "./actions/ban";
import { DeleteUser } from "./actions/delete";
import { Impersonate } from "./actions/impersonate";

interface UserHeaderProps {
  readonly id: string;
}

export const UserHeader = ({ id }: UserHeaderProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const session = authClient.useSession();
  const { data: user } = useQuery(admin.queries.users.get({ id }));
  const [dialog, setDialog] = useState<"ban" | "lift" | "delete" | null>(null);

  if (!user) return null;

  const isMe = user.id === session.data?.user.id;
  const dialogProps = (name: "ban" | "lift" | "delete") => ({
    user,
    open: dialog === name,
    onOpenChange: (open: boolean) => setDialog(open ? name : null),
  });

  return (
    <>
      <RecordHeader
        backHref={pathsConfig.admin.users.index}
        backLabel={t("common:users")}
        leading={
          // As big as a workspace's logo: it spans the name and the email.
          <MemberAvatar
            name={user.name}
            image={user.image}
            size="lg"
            className="size-14 *:size-full *:text-xl"
          />
        }
        title={<bdi>{user.name}</bdi>}
        description={
          // The copy button is taller than its line: it takes no extra room.
          <span className="-my-1.5 flex min-w-0 flex-wrap items-center gap-x-2 max-md:-my-3">
            <CopyValue value={user.email} label={t("common:email")} />
            {!user.emailVerified && (
              <Badge variant="outline">{t("common:unverified")}</Badge>
            )}
            {user.isAnonymous && (
              <Badge variant="outline">{t("common:anonymous")}</Badge>
            )}
            {isMe && <Badge variant="outline">{t("common:you")}</Badge>}
            {user.banned && (
              <Badge variant="destructive">{t("common:banned")}</Badge>
            )}
          </span>
        }
        actions={
          // Nobody signs in as, bans or deletes themselves.
          isMe ? null : (
            <>
              <Impersonate id={id} name={user.name} />
              <RowMenu name={user.name}>
                <DropdownMenuItem
                  onClick={() => setDialog(user.banned ? "lift" : "ban")}
                >
                  {user.banned
                    ? t("admin:users.user.unban.action")
                    : t("admin:users.user.ban.action")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setDialog("delete")}
                >
                  {t("admin:users.user.delete.action")}
                </DropdownMenuItem>
              </RowMenu>
            </>
          )
        }
      />
      <BanUser {...dialogProps("ban")} />
      <LiftBan {...dialogProps("lift")} />
      <DeleteUser {...dialogProps("delete")} />
    </>
  );
};
