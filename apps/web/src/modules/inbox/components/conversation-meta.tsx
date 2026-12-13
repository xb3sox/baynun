import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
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
  ai: { variant: "secondary", Icon: Icons.Bot },
  waiting: { variant: "destructive", Icon: Icons.Headset },
  human: { variant: "success", Icon: Icons.UserCheck },
  external: { variant: "outline", Icon: Icons.Plug },
  closed: { variant: "outline", Icon: Icons.CircleCheck },
} satisfies Record<
  HandlingState,
  {
    variant: "secondary" | "destructive" | "success" | "outline";
    Icon: React.ComponentType<{ className?: string }>;
  }
>;

/** Who answers now: AI, waiting for a human, a human, external, resolved. */
export function HandlingBadge({ status }: { status: ConversationStatus }) {
  const { t } = useTranslation("dashboard");
  const state = handlingStateOf(status);
  const { variant, Icon } = HANDLING_STYLE[state];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden className="size-3" />
      {t(`inbox.handling.${state}`)}
    </Badge>
  );
}
