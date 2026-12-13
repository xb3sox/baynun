import * as z from "zod";

export const storagePathSchema = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.includes("..") && !path.startsWith("/") && !path.includes("\\"),
    { message: "Invalid path" },
  );

/**
 * A stored object's key, as listed or saved on a row (not a path a caller
 * typed). S3 keys are literal, so ".." inside a name ("Q3..final.pdf") is
 * fine; only a whole "." or ".." segment is refused, since a URL would
 * resolve it to another key.
 */
export const storageKeySchema = z
  .string()
  .min(1)
  .refine(
    (key) =>
      !key.startsWith("/") &&
      !key.includes("\\") &&
      !key.split("/").some((segment) => segment === "." || segment === ".."),
    { message: "Invalid key" },
  );

export const getObjectUrlSchema = z.object({
  path: storagePathSchema,
});

export const getUploadUrlSchema = getObjectUrlSchema.extend({
  contentType: z.string().min(1).max(255),
  contentLength: z.number().int().positive(),
});

/**
 * A "folder" to list: a valid path ending in "/", so `abc/` can never match
 * the objects of a sibling such as `abcdef/`.
 */
export const listObjectsSchema = z.object({
  prefix: storagePathSchema.refine((prefix) => prefix.endsWith("/"), {
    message: "Prefix must end with /",
  }),
});

export type GetObjectUrlInput = z.input<typeof getObjectUrlSchema>;
export type GetUploadUrlInput = z.input<typeof getUploadUrlSchema>;
export type ListObjectsInput = z.input<typeof listObjectsSchema>;
