import type { MissionChannel } from "../../lib/missions";

/** What a channel sends from: a number, a bot or a Page. */
export const SENDER_TEXT = {
  whatsapp: {
    label: "missions.fields.number",
    placeholder: "missions.fields.numberPlaceholder",
    empty: "missions.fields.noNumbers",
  },
  telegram: {
    label: "missions.fields.bot",
    placeholder: "missions.fields.botPlaceholder",
    empty: "missions.fields.noBots",
  },
  messenger: {
    label: "missions.fields.page",
    placeholder: "missions.fields.pagePlaceholder",
    empty: "missions.fields.noPages",
  },
  instagram: {
    label: "missions.fields.page",
    placeholder: "missions.fields.pagePlaceholder",
    empty: "missions.fields.noInstagramPages",
  },
} as const satisfies Record<MissionChannel, Record<string, string>>;
