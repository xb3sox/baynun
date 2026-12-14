import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { contactFieldTypeEnum } from "@workspace/db/schema";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { staffActorOf } from "../leads/router";
import { MAX_IMPORT_BYTES, MAX_NAME_CHARS } from "./csv";
import { FIELD_KEY, MAX_SELECT_OPTIONS } from "./fields";
import { contactFilterParam, contactFilterSchema } from "./filters";
import { deleteContactMemory } from "./memory";
import {
  addContactNote,
  createContactField,
  createContactSegment,
  deleteContactField,
  deleteContactNote,
  deleteContactSegment,
  exportContacts,
  findContactDuplicates,
  getContact,
  importContacts,
  listContactFields,
  listContacts,
  listContactSegments,
  mergeContacts,
  updateContact,
  updateContactField,
  updateContactSegment,
} from "./service";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const id = z.string().trim().min(1).max(128);

const listQuerySchema = z.object({
  filter: contactFilterParam.optional(),
  segmentId: id.optional(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const exportQuerySchema = z.object({
  filter: contactFilterParam.optional(),
  segmentId: id.optional(),
});

const nullableText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

const updateContactSchema = z
  .object({
    name: nullableText(MAX_NAME_CHARS).transform((v) => (v === "" ? null : v)),
    // Normalised (and refused if invalid) by the service.
    phone: nullableText(40),
    email: nullableText(254),
    customFields: z
      .record(z.string().regex(FIELD_KEY), z.string().max(1000).nullable())
      .refine((v) => Object.keys(v).length <= 50, "Too many fields")
      .optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: "Nothing to update",
  });

const noteSchema = z.object({ body: z.string().trim().min(1).max(4000) });

const mergeSchema = z.object({ sourceContactId: id });

const importSchema = z.object({
  // Characters, not bytes: the service also checks the byte budget.
  csv: z.string().min(1).max(MAX_IMPORT_BYTES),
  dryRun: z.boolean().default(false),
});

const fieldLabel = z.string().trim().min(1).max(60);
const fieldOptions = z
  .array(z.string().trim().min(1).max(60))
  .max(MAX_SELECT_OPTIONS);

const createFieldSchema = z.object({
  key: z.string().regex(FIELD_KEY),
  label: fieldLabel,
  type: z.enum(contactFieldTypeEnum.enumValues).default("text"),
  options: fieldOptions.default([]),
});

const updateFieldSchema = z
  .object({
    label: fieldLabel.optional(),
    options: fieldOptions.optional(),
    position: z.number().int().min(0).max(1000).optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: "Nothing to update",
  });

const segmentName = z.string().trim().min(1).max(80);

const createSegmentSchema = z.object({
  name: segmentName,
  filter: contactFilterSchema,
});

const updateSegmentSchema = z
  .object({
    name: segmentName.optional(),
    filter: contactFilterSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.filter !== undefined, {
    message: "Nothing to update",
  });

/**
 * Any member works contacts (as leads and the inbox); admins define fields
 * and run bulk import, export and merge.
 */
const member =
  (role: MemberRole = MemberRole.MEMBER) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

const workspaceOf = (c: Context) => c.req.param("id") ?? "";

export const contactsRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", member(), validate("query", listQuerySchema), async (c) =>
    c.json(
      await listContacts({
        ...c.req.valid("query"),
        workspaceId: workspaceOf(c),
      }),
    ),
  )
  .get(
    "/export",
    member(MemberRole.ADMIN),
    validate("query", exportQuerySchema),
    async (c) => {
      const file = await exportContacts(staffActorOf(c), c.req.valid("query"));
      return c.body(file.body, 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${file.filename}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-export-truncated": file.truncated ? "1" : "0",
      });
    },
  )
  .post(
    "/import",
    member(MemberRole.ADMIN),
    validate("json", importSchema),
    async (c) =>
      c.json(await importContacts(staffActorOf(c), c.req.valid("json"))),
  )
  .get("/fields", member(), async (c) =>
    c.json({ fields: await listContactFields(workspaceOf(c)) }),
  )
  .post(
    "/fields",
    member(MemberRole.ADMIN),
    validate("json", createFieldSchema),
    async (c) =>
      c.json(
        {
          field: await createContactField(staffActorOf(c), c.req.valid("json")),
        },
        201,
      ),
  )
  .patch(
    "/fields/:fieldId",
    member(MemberRole.ADMIN),
    validate("json", updateFieldSchema),
    async (c) =>
      c.json({
        field: await updateContactField(
          staffActorOf(c),
          c.req.param("fieldId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/fields/:fieldId", member(MemberRole.ADMIN), async (c) => {
    await deleteContactField(staffActorOf(c), c.req.param("fieldId"));
    return c.json({ success: true });
  })
  .get("/segments", member(), async (c) =>
    c.json({ segments: await listContactSegments(workspaceOf(c)) }),
  )
  .post(
    "/segments",
    member(),
    validate("json", createSegmentSchema),
    async (c) =>
      c.json(
        {
          segment: await createContactSegment(
            staffActorOf(c),
            c.req.valid("json"),
          ),
        },
        201,
      ),
  )
  .patch(
    "/segments/:segmentId",
    member(),
    validate("json", updateSegmentSchema),
    async (c) =>
      c.json({
        segment: await updateContactSegment(
          staffActorOf(c),
          c.req.param("segmentId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/segments/:segmentId", member(), async (c) => {
    await deleteContactSegment(staffActorOf(c), c.req.param("segmentId"));
    return c.json({ success: true });
  })
  .get("/:contactId", member(), async (c) =>
    c.json({
      contact: await getContact(workspaceOf(c), c.req.param("contactId")),
    }),
  )
  .patch(
    "/:contactId",
    member(),
    validate("json", updateContactSchema),
    async (c) =>
      c.json({
        contact: await updateContact(
          staffActorOf(c),
          c.req.param("contactId"),
          c.req.valid("json"),
        ),
      }),
  )
  .get("/:contactId/duplicates", member(), async (c) =>
    c.json({
      contacts: await findContactDuplicates(
        workspaceOf(c),
        c.req.param("contactId"),
      ),
    }),
  )
  .post(
    "/:contactId/merge",
    member(MemberRole.ADMIN),
    validate("json", mergeSchema),
    async (c) =>
      c.json({
        contact: await mergeContacts(
          staffActorOf(c),
          c.req.param("contactId"),
          c.req.valid("json").sourceContactId,
        ),
      }),
  )
  .post(
    "/:contactId/notes",
    member(),
    validate("json", noteSchema),
    async (c) =>
      c.json(
        {
          note: await addContactNote(
            staffActorOf(c),
            c.req.param("contactId"),
            c.req.valid("json").body,
          ),
        },
        201,
      ),
  )
  // Contact memory (issue #603): an admin or the owner forgets one
  // reflection, or all of them.
  .delete("/:contactId/memory", member(MemberRole.ADMIN), async (c) =>
    c.json(
      await deleteContactMemory(staffActorOf(c), c.req.param("contactId")),
    ),
  )
  .delete("/:contactId/memory/:memoryId", member(MemberRole.ADMIN), async (c) =>
    c.json(
      await deleteContactMemory(
        staffActorOf(c),
        c.req.param("contactId"),
        c.req.param("memoryId"),
      ),
    ),
  )
  .delete("/:contactId/notes/:noteId", member(), async (c) => {
    await deleteContactNote(
      staffActorOf(c),
      c.req.param("contactId"),
      c.req.param("noteId"),
    );
    return c.json({ success: true });
  });
