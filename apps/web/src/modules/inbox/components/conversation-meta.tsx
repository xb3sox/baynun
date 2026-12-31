import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { ONE_LINE } from "../lib/one-line";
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
  widget: Icons.Globe2,
  hosted: Icons.Link2,
  api: Icons.Code,
  whatsapp: Icons.MessageCircle,
  telegram: Icons.Send,
  messenger: Icons.MessagesSquare,
  instagram: Icons.Camera,
  email: Icons.Mail,
  chatwoot: Icons.Inbox,
  voice: Icons.Phone,
  playground: Icons.Atom,
} satisfies Record<Channel, React.ComponentType<{ className?: string }>>;

/** The channel's icon alone, where its name is said beside it. */
export function ChannelGlyph({ channel }: { channel: Channel }) {
  const Icon = CHANNEL_ICONS[channel];
  return <Icon aria-hidden />;
}

/** Channel glyph plus its name for assistive tech. */
export function ChannelIcon({ channel }: { channel: Channel }) {
  const { t } = useTranslation("dashboard");
  const Icon = CHANNEL_ICONS[channel];
  return (
    <span
      title={t(`inbox.channels.${channel}`)}
      className="text-muted-foreground inline-flex shrink-0 items-center"
    >
      <Icon aria-hidden className="size-4" />
      <span className="sr-only">{t(`inbox.channels.${channel}`)}</span>
    </span>
  );
}

/** Colour only where it asks for something, or says a person has it. */
const HANDLING_STYLE = {
  ai: { text: "text-muted-foreground", dot: "bg-muted-foreground/60" },
  waiting: { text: "text-warning", dot: "bg-warning" },
  human: { text: "text-foreground", dot: "bg-success" },
  external: { text: "text-muted-foreground", dot: "bg-muted-foreground/60" },
  closed: { text: "text-muted-foreground", dot: "bg-muted-foreground/60" },
} satisfies Record<HandlingState, { text: string; dot: string }>;

/**
 * Who answers now: AI, waiting for a human, a human, external, resolved. A
 * dot and a word, never colour alone (BRAND §4.5). `children` replaces the
 * short word where a sentence fits; `detail` (since when, or who) follows it.
 * How long somebody waits is never cut: without room it goes below the word.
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
  const { text, dot } = HANDLING_STYLE[state];
  const isWaiting = state === "waiting";
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-start gap-1.5 text-xs font-medium",
        text,
        className,
      )}
    >
      <span aria-hidden className="flex h-lh shrink-0 items-center">
        <span className={cn("size-2 rounded-full", dot)} />
      </span>
      <span
        className={cn(
          "flex min-w-0 gap-x-3 overflow-x-clip",
          isWaiting && "flex-wrap",
        )}
      >
        <span className={ONE_LINE}>
          {children ?? t(`inbox.handling.${state}`)}
        </span>
        {detail ? (
          <span
            className={cn("relative flex", isWaiting ? "shrink-0" : "min-w-0")}
          >
            {/* In the gap; at the start of a line it is outside, so unseen. */}
            <span aria-hidden className="absolute -start-2">
              ·
            </span>
            {detail}
          </span>
        ) : null}
      </span>
    </span>
  );
}
