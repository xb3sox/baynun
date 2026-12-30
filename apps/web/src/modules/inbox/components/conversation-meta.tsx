import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { handlingStateOf } from "../lib/state";

import type { ConversationStatus, HandlingState } from "../lib/state";

type Channel =
  | "playground"
  | "widget"
  | "hosted"
  | "api"
  | "whatsapp"
  | "telegram"
  | "messenger"
  | "instagram"
  | "email"
  | "chatwoot"
  | "voice";

const CHANNEL_ICONS = {
  widget: Icons.MessageCircle,
  hosted: Icons.Globe2,
  api: Icons.Code,
  whatsapp: Icons.Phone,
  telegram: Icons.Send,
  messenger: Icons.MessagesSquare,
  instagram: Icons.Camera,
  email: Icons.Mail,
  chatwoot: Icons.Inbox,
  voice: Icons.Headset,
  playground: Icons.Atom,
} satisfies Record<Channel, React.ComponentType<{ className?: string }>>;

/** Channel glyph plus its name for assistive tech. */
export function ChannelIcon({ channel }: { channel: Channel }) {
  const { t } = useTranslation("dashboard");
  const Icon = CHANNEL_ICONS[channel];
  return (
    <span className="text-muted-foreground inline-flex shrink-0 items-center">
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{t(`inbox.channels.${channel}`)}</span>
    </span>
  );
}

const HANDLING_STYLE = {
  ai: { color: "text-muted-foreground", Icon: Icons.Bot },
  waiting: { color: "text-warning", Icon: Icons.Headset },
  human: { color: "text-success", Icon: Icons.UserCheck },
  external: { color: "text-muted-foreground", Icon: Icons.Plug },
  closed: { color: "text-muted-foreground", Icon: Icons.CircleCheck },
} satisfies Record<
  HandlingState,
  { color: string; Icon: React.ComponentType<{ className?: string }> }
>;

/**
 * Who answers now: AI, waiting for a human, a human, external, resolved. A
 * word in the status colour with an icon (BRAND §4.5). `children` replaces the
 * short word where a sentence fits; `detail` (since when, or who) follows it
 * and is the last part to be cut.
 */
export function HandlingStatus({
  status,
  className,
  detail,
  children,
}: {
  status: ConversationStatus;
  className?: string;
  detail?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const state = handlingStateOf(status);
  const { color, Icon } = HANDLING_STYLE[state];
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1 text-xs font-medium",
        color,
        state === "waiting" && "bg-warning-tint rounded-full px-2 py-0.5",
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {children ?? t(`inbox.handling.${state}`)}
      </span>
      {detail ? (
        <>
          <span aria-hidden>·</span>
          <span
            className={cn("flex min-w-0", state === "waiting" && "shrink-0")}
          >
            {detail}
          </span>
        </>
      ) : null}
    </span>
  );
}
