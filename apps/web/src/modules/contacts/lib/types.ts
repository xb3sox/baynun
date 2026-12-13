import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

type Contacts = (typeof api.organizations)[":id"]["contacts"];

export type ContactSummary = InferResponseType<
  Contacts["$get"],
  200
>["contacts"][number];

export type ContactDetail = InferResponseType<
  Contacts[":contactId"]["$get"],
  200
>["contact"];

export type ContactFieldDef = InferResponseType<
  Contacts["fields"]["$get"],
  200
>["fields"][number];

export type ContactSegment = InferResponseType<
  Contacts["segments"]["$get"],
  200
>["segments"][number];

export type ContactDuplicate = InferResponseType<
  Contacts[":contactId"]["duplicates"]["$get"],
  200
>["contacts"][number];

export type ImportResult = InferResponseType<Contacts["import"]["$post"], 200>;
