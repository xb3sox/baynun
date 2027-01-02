import { saveSignupLocale } from "../../lib/user-locale";
import { welcomeConfirmedUser, welcomeNewUser } from "../../lib/welcome-email";
import { DatabaseHooks } from "../types";
import { create } from "./create";
import { deleteUser } from "./delete";

export const user = {
  create: {
    ...create,
    after: async (created, ctx) => {
      await create.after(created, ctx);
      if (ctx) await saveSignupLocale(created.id, ctx);
      await welcomeNewUser(created, ctx);
    },
  },
  update: {
    // Null when the row is gone; `updateMany` passes a count.
    after: async (updated, ctx) => {
      if (updated?.id) await welcomeConfirmedUser(updated, ctx);
    },
  },
  delete: deleteUser,
} satisfies NonNullable<DatabaseHooks["user"]>;
