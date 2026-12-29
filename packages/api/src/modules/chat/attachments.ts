import { generateText } from "ai";
import { createHash } from "node:crypto";
import * as z from "zod";

import { and, asc, eq, sql } from "@workspace/db";
import {
  aiCostEvent,
  chatwootMapping,
  messageAttachment,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";
import {
  deleteObject,
  getSignedUrl,
  getUploadUrl,
} from "@workspace/storage/server";

import { env } from "../../env";
import { assertWorkspaceSpendCap } from "../abuse/service";
import { reportModelFailure } from "../ai/outage";
import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { assertWorkspaceStorageQuota } from "../billing/entitlements";
import { createChatwootEscalationAdapter } from "../escalation/chatwoot-adapter";
import { calculateModelCostUsd } from "./model-gateway";

import type { IEscalationProvider } from "../core/contracts";
import type { SelectConversation } from "@workspace/db/schema";
import type { Context } from "hono";

export const MAX_VISITOR_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5MB
export const MAX_ATTACHMENTS_PER_CONVERSATION = 10;
export const MAX_ATTACHMENTS_PER_MESSAGE = 3;

const ALLOWED_IMAGE_MIMES: Record<
  "image/png" | "image/jpeg" | "image/gif" | "image/webp",
  "png" | "jpg" | "gif" | "webp"
> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const DANGEROUS_CLAIMED_MIME_TYPES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/x-msdownload",
  "application/x-executable",
  "application/x-dosexec",
  "application/x-sh",
  "application/x-shellscript",
  "application/x-httpd-php",
]);

const jsonAttachmentUploadSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().max(128).optional(),
  base64: z.string().min(1).max(7_200_000),
});

export interface SniffedImageInfo {
  mimeType: keyof typeof ALLOWED_IMAGE_MIMES;
  ext: "png" | "jpg" | "gif" | "webp";
}

export function sniffAllowedImageMimeType(
  buffer: Buffer,
): SniffedImageInfo | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (
    buffer.length >= 12 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // GIF: GIF87a or GIF89a
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString("ascii");
    if (header === "GIF87a" || header === "GIF89a") {
      return { mimeType: "image/gif", ext: "gif" };
    }
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }

  return null;
}

export function sanitizeAttachmentFilename(
  rawFilename: string,
  verifiedExt: string,
): string {
  const baseName = rawFilename
    .replace(/.*[/\\]/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.+$/, "")
    .slice(0, 100);

  const stem = baseName.replace(/\.[a-zA-Z0-9]+$/, "") || "attachment";
  return `${stem.slice(0, 90)}.${verifiedExt}`;
}

export function validateAndNormalizeImageUpload(input: {
  buffer: Buffer;
  filename: string;
  claimedContentType?: string;
}) {
  if (input.buffer.byteLength === 0) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "attachment.empty",
      message: "Attachment file cannot be empty",
    });
  }

  if (input.buffer.byteLength > MAX_VISITOR_ATTACHMENT_BYTES) {
    throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
      code: "attachment.file_too_large",
      message: `Attachment exceeds maximum size of ${MAX_VISITOR_ATTACHMENT_BYTES} bytes`,
    });
  }

  const normalizedClaim = input.claimedContentType
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (normalizedClaim && DANGEROUS_CLAIMED_MIME_TYPES.has(normalizedClaim)) {
    throw new HttpException(HttpStatusCode.UNSUPPORTED_MEDIA_TYPE, {
      code: "attachment.unsupported_type",
      message: "Executable, script, and SVG uploads are not permitted",
    });
  }

  const sniffed = sniffAllowedImageMimeType(input.buffer);
  if (!sniffed) {
    throw new HttpException(HttpStatusCode.UNSUPPORTED_MEDIA_TYPE, {
      code: "attachment.unsupported_type",
      message: "Only verified PNG, JPEG, GIF, and WebP images are permitted",
    });
  }

  const sanitizedFilename = sanitizeAttachmentFilename(
    input.filename,
    sniffed.ext,
  );
  const sha256 = createHash("sha256").update(input.buffer).digest("hex");

  return {
    mimeType: sniffed.mimeType,
    ext: sniffed.ext,
    sanitizedFilename,
    sha256,
    sizeBytes: input.buffer.byteLength,
  };
}

export async function analyzeImageForVision(
  input: {
    workspaceId?: string;
    agentId?: string;
    buffer: Buffer;
    mimeType: string;
    filename: string;
    sizeBytes: number;
    visionEnabled: boolean;
  },
  deps: {
    generateVisionSummary?: (
      buffer: Buffer,
      mimeType: string,
    ) => Promise<string>;
  } = {},
): Promise<string | null> {
  if (!input.visionEnabled) {
    return null;
  }

  if (deps.generateVisionSummary) {
    const summary = await deps.generateVisionSummary(
      input.buffer,
      input.mimeType,
    );
    return summary.trim().slice(0, 500) || null;
  }

  if (!isChatLive()) {
    return `[Image attachment: ${input.filename} (${input.mimeType}, ${input.sizeBytes} bytes)]`;
  }

  try {
    // Vision needs an image-capable model; the platform chat model is it.
    const modelName = aiConfig.chatModel;
    const res = await generateText({
      model: resolveLanguageModel(modelName),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Briefly describe what this customer support screenshot/image shows in 1-2 factual sentences.",
            },
            {
              type: "image",
              image: new Uint8Array(input.buffer),
              mediaType: input.mimeType,
            },
          ],
        },
      ],
      abortSignal: AbortSignal.timeout(10_000),
    });

    if (input.workspaceId && input.agentId) {
      const promptTokens = res.usage.inputTokens ?? 0;
      const completionTokens = res.usage.outputTokens ?? 0;
      if (promptTokens > 0 || completionTokens > 0) {
        const estimatedCostUsd = calculateModelCostUsd(
          modelName,
          promptTokens,
          completionTokens,
        );
        await db.insert(aiCostEvent).values({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          model: modelName,
          promptTokens,
          completionTokens,
          estimatedCostUsd: estimatedCostUsd.toFixed(6),
        });
      }
    }

    const trimmed = res.text.trim();
    return trimmed
      ? trimmed.slice(0, 500)
      : `[Image attachment: ${input.filename} (${input.mimeType}, ${input.sizeBytes} bytes)]`;
  } catch (error) {
    await reportModelFailure(error, { model: aiConfig.chatModel });
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      "Vision image summary fell back to metadata description",
    );
    return `[Image attachment: ${input.filename} (${input.mimeType}, ${input.sizeBytes} bytes)]`;
  }
}

async function defaultUploadAttachmentToStorage(
  path: string,
  contentType: string,
  buffer: Buffer,
): Promise<void> {
  const { url } = await getUploadUrl({
    path,
    contentType,
    contentLength: buffer.byteLength,
  });

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "content-type": contentType,
      "content-length": String(buffer.byteLength),
    },
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "storage.upload_failed",
      message: `Failed to store visitor attachment (${res.status})`,
    });
  }
}

export const MAX_RAW_UPLOAD_REQUEST_BYTES = 7_500_000;

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimitExceeded: () => Error,
): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw onLimitExceeded();
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, totalBytes);
}

export async function downloadAttachmentFromStorage(
  storagePath: string,
): Promise<Buffer | undefined> {
  try {
    const { url } = await getSignedUrl({ path: storagePath });
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok || !res.body) {
      return undefined;
    }

    const declaredLength = res.headers.get("content-length");
    if (declaredLength) {
      const parsed = Number.parseInt(declaredLength, 10);
      if (Number.isFinite(parsed) && parsed > MAX_VISITOR_ATTACHMENT_BYTES) {
        logger.warn(
          { storagePath, declaredLength: parsed },
          "Attachment binary in storage exceeds max permitted bytes",
        );
        return undefined;
      }
    }

    return await readStreamWithLimit(
      res.body,
      MAX_VISITOR_ATTACHMENT_BYTES,
      () => new Error("Downloaded attachment exceeds maximum permitted size"),
    );
  } catch (error) {
    logger.warn(
      {
        storagePath,
        error: error instanceof Error ? error.message : String(error),
      },
      "Failed to download attachment binary from storage",
    );
    return undefined;
  }
}

export async function parseIncomingAttachmentPayload(c: Context): Promise<{
  filename: string;
  claimedContentType?: string;
  buffer: Buffer;
}> {
  const rawLengthHeader = c.req.header("content-length");
  if (rawLengthHeader) {
    const declared = Number.parseInt(rawLengthHeader, 10);
    if (Number.isFinite(declared) && declared > MAX_RAW_UPLOAD_REQUEST_BYTES) {
      throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
        code: "attachment.file_too_large",
        message: "Upload payload exceeds maximum permitted size",
      });
    }
  }

  const rawStream = c.req.raw.body;
  if (!rawStream) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "attachment.invalid_payload",
      message: "Request body is required",
    });
  }

  const rawBodyBuffer = await readStreamWithLimit(
    rawStream,
    MAX_RAW_UPLOAD_REQUEST_BYTES,
    () =>
      new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
        code: "attachment.file_too_large",
        message: "Upload payload exceeds maximum permitted size",
      }),
  );

  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";

  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      const boundedReq = new Request(c.req.url, {
        method: "POST",
        headers: c.req.raw.headers,
        body: new Uint8Array(rawBodyBuffer),
      });
      formData = await boundedReq.formData();
    } catch {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "attachment.invalid_payload",
        message: "Malformed multipart/form-data upload payload",
      });
    }

    const entry = formData.get("file");
    if (!entry || typeof entry === "string") {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "attachment.missing_file",
        message: "Multipart upload requires a 'file' field",
      });
    }

    if (entry.size > MAX_VISITOR_ATTACHMENT_BYTES) {
      throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
        code: "attachment.file_too_large",
        message: `Attachment exceeds maximum size of ${MAX_VISITOR_ATTACHMENT_BYTES} bytes`,
      });
    }

    const buffer = Buffer.from(await entry.arrayBuffer());
    const filename =
      "name" in entry && typeof entry.name === "string" && entry.name.trim()
        ? entry.name
        : "attachment";

    return {
      filename,
      claimedContentType: entry.type || undefined,
      buffer,
    };
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBodyBuffer.toString("utf8"));
  } catch {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "attachment.invalid_payload",
      message: "Expected multipart/form-data or JSON base64 payload",
    });
  }

  const parsed = jsonAttachmentUploadSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "attachment.invalid_payload",
      message: parsed.error.issues[0]?.message ?? "Invalid attachment payload",
    });
  }

  let cleanBase64 = parsed.data.base64.trim();
  let claimedFromDataUri: string | undefined;
  const dataUriMatch = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(
    cleanBase64,
  );
  if (dataUriMatch) {
    claimedFromDataUri = dataUriMatch[1];
    cleanBase64 = dataUriMatch[2] ?? "";
  }

  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64) ||
    cleanBase64.length % 4 !== 0
  ) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "attachment.invalid_base64",
      message: "Attachment base64 encoding is invalid",
    });
  }

  const buffer = Buffer.from(cleanBase64, "base64");
  if (buffer.byteLength > MAX_VISITOR_ATTACHMENT_BYTES) {
    throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
      code: "attachment.file_too_large",
      message: `Attachment exceeds maximum size of ${MAX_VISITOR_ATTACHMENT_BYTES} bytes`,
    });
  }

  return {
    filename: parsed.data.filename,
    claimedContentType: parsed.data.contentType ?? claimedFromDataUri,
    buffer,
  };
}

export async function uploadConversationAttachment(
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
    conversationStatus: SelectConversation["status"];
    filename: string;
    claimedContentType?: string;
    buffer: Buffer;
    visionEnabled: boolean;
    actorType: "user" | "system";
    actorId?: string;
  },
  deps: {
    uploadToStorage?: (
      path: string,
      contentType: string,
      buffer: Buffer,
    ) => Promise<void>;
    generateVisionSummary?: (
      buffer: Buffer,
      mimeType: string,
    ) => Promise<string>;
    chatwootAdapter?: IEscalationProvider;
  } = {},
) {
  if (input.conversationStatus === "closed") {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "chat.conversation_closed",
      message: "Cannot upload attachments to a closed conversation",
    });
  }

  const validated = validateAndNormalizeImageUpload({
    buffer: input.buffer,
    filename: input.filename,
    claimedContentType: input.claimedContentType,
  });

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(messageAttachment)
    .where(
      and(
        eq(messageAttachment.workspaceId, input.workspaceId),
        eq(messageAttachment.conversationId, input.conversationId),
      ),
    );

  if ((countRow?.count ?? 0) >= MAX_ATTACHMENTS_PER_CONVERSATION) {
    throw new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
      code: "attachment.limit_exceeded",
      message: `Maximum ${MAX_ATTACHMENTS_PER_CONVERSATION} attachments allowed per conversation`,
      headers: { "Retry-After": "60" },
    });
  }

  await assertWorkspaceStorageQuota(input.workspaceId, validated.sizeBytes);

  if (input.visionEnabled) {
    await assertWorkspaceSpendCap({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      channel: "attachment_vision",
    });
  }

  const attachmentId = generateId();
  const storagePath = `workspaces/${input.workspaceId}/conversations/${input.conversationId}/attachments/${attachmentId}.${validated.ext}`;

  const uploadFn = deps.uploadToStorage ?? defaultUploadAttachmentToStorage;
  await uploadFn(storagePath, validated.mimeType, input.buffer);

  const visionSummary = await analyzeImageForVision(
    {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      buffer: input.buffer,
      mimeType: validated.mimeType,
      filename: validated.sanitizedFilename,
      sizeBytes: validated.sizeBytes,
      visionEnabled: input.visionEnabled,
    },
    { generateVisionSummary: deps.generateVisionSummary },
  );

  const created = await db
    .transaction(async (tx) => {
      const [saved] = await tx
        .insert(messageAttachment)
        .values({
          id: attachmentId,
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          conversationId: input.conversationId,
          filename: validated.sanitizedFilename,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
          sha256: validated.sha256,
          storagePath,
          visionSummary,
        })
        .returning();

      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: input.actorType,
          actorId: input.actorId,
          action: "conversation.attachment_uploaded",
          resourceType: "message_attachment",
          resourceId: attachmentId,
          diff: {
            conversationId: input.conversationId,
            mimeType: validated.mimeType,
            sizeBytes: validated.sizeBytes,
            visionEnabled: input.visionEnabled,
          },
        },
        tx,
      );

      return saved;
    })
    .catch(async (error: unknown) => {
      // The chat was deleted meanwhile (#997): leave no file behind.
      await deleteObject({ path: storagePath }).catch(() => undefined);
      throw error;
    });

  let forwardedToChatwootAt = created?.forwardedToChatwootAt ?? null;
  if (input.conversationStatus === "escalated") {
    const [mapping] = await db
      .select()
      .from(chatwootMapping)
      .where(
        and(
          eq(chatwootMapping.conversationId, input.conversationId),
          eq(chatwootMapping.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);

    if (mapping) {
      const adapter =
        deps.chatwootAdapter ??
        createChatwootEscalationAdapter({
          liveSyncEnabled: true,
          baseUrl: env.CHATWOOT_BASE_URL,
          apiToken: env.CHATWOOT_API_TOKEN,
          accountId: env.CHATWOOT_ACCOUNT_ID,
          inboxId: env.CHATWOOT_INBOX_ID,
        });

      try {
        const signed = await getSignedUrl({ path: storagePath });
        await adapter.sendMessage(
          input.workspaceId,
          mapping.chatwootConversationId,
          `Visitor uploaded image attachment: ${validated.sanitizedFilename}`,
          [
            {
              filename: validated.sanitizedFilename,
              mimeType: validated.mimeType,
              sizeBytes: validated.sizeBytes,
              downloadUrl: signed.url,
              buffer: input.buffer,
            },
          ],
        );
        const forwardedNow = new Date();
        await db
          .update(messageAttachment)
          .set({ forwardedToChatwootAt: forwardedNow })
          .where(
            and(
              eq(messageAttachment.id, attachmentId),
              eq(messageAttachment.workspaceId, input.workspaceId),
            ),
          );
        forwardedToChatwootAt = forwardedNow;
      } catch (error) {
        logger.error(
          {
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
            attachmentId,
            error: error instanceof Error ? error.message : String(error),
          },
          "Post-escalation attachment forwarding to Chatwoot failed; attachment remains saved",
        );
      }
    }
  }

  const { url: downloadUrl } = await getSignedUrl({ path: storagePath });

  return {
    attachment: {
      id: attachmentId,
      conversationId: input.conversationId,
      messageId: created?.messageId ?? null,
      filename: validated.sanitizedFilename,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      sha256: validated.sha256,
      visionSummary,
      forwardedToChatwootAt,
      downloadUrl,
      createdAt: created?.createdAt ?? new Date(),
    },
  };
}

export async function listConversationAttachments(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
}) {
  const rows = await db
    .select()
    .from(messageAttachment)
    .where(
      and(
        eq(messageAttachment.workspaceId, input.workspaceId),
        eq(messageAttachment.agentId, input.agentId),
        eq(messageAttachment.conversationId, input.conversationId),
      ),
    )
    .orderBy(asc(messageAttachment.createdAt), asc(messageAttachment.id));

  return Promise.all(
    rows.map(async (row) => {
      const { url: downloadUrl } = await getSignedUrl({
        path: row.storagePath,
      });
      return {
        id: row.id,
        conversationId: row.conversationId,
        messageId: row.messageId,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        sha256: row.sha256,
        visionSummary: row.visionSummary,
        forwardedToChatwootAt: row.forwardedToChatwootAt,
        downloadUrl,
        createdAt: row.createdAt,
      };
    }),
  );
}
