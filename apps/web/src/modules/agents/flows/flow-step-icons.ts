import { Icons } from "@workspace/ui-web/icons";

import type { FlowNodeType } from "./flows";
import type { ComponentType, SVGProps } from "react";

export const FLOW_STEP_ICONS: Record<
  FlowNodeType,
  ComponentType<SVGProps<SVGSVGElement>>
> = {
  start: Icons.LogIn,
  message: Icons.MessageCircle,
  buttons: Icons.Menu,
  question: Icons.MessageCircleQuestion,
  condition: Icons.Filter,
  http: Icons.Webhook,
  handoff: Icons.Headset,
  ai: Icons.MessagesSquare,
  end: Icons.CircleCheck,
};
