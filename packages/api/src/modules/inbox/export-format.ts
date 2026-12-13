/**
 * Conversation export formats (issue #160). Pure, so the CSV escaping and
 * formula-injection guard are unit-tested without a database.
 */

export interface ExportMessage {
  id: string;
  createdAt: Date;
  senderType: string;
  content: string;
  deliveryStatus: string | null;
}

export interface ExportConversation {
  id: string;
  channel: string;
  status: string;
  agentName: string;
  title: string | null;
  createdAt: Date;
  contact: {
    name: string | null;
    email: string | null;
    phone: string | null;
  } | null;
}

export interface ConversationExport {
  exportedAt: Date;
  /** True only for a staff export that asked for internal notes. */
  includesInternalNotes: boolean;
  conversation: ExportConversation;
  messages: ExportMessage[];
}

/** Internal notes are staff-only; every exported row says whether it is one. */
export const isInternalNote = (m: Pick<ExportMessage, "senderType">) =>
  m.senderType === "note";

export function toExportJson(data: ConversationExport): string {
  return JSON.stringify(
    {
      exportedAt: data.exportedAt.toISOString(),
      includesInternalNotes: data.includesInternalNotes,
      conversation: {
        ...data.conversation,
        createdAt: data.conversation.createdAt.toISOString(),
      },
      messages: data.messages.map((m) => ({
        id: m.id,
        createdAt: m.createdAt.toISOString(),
        sender: m.senderType,
        internalNote: isInternalNote(m),
        deliveryStatus: m.deliveryStatus,
        content: m.content,
      })),
    },
    null,
    2,
  );
}

/**
 * Spreadsheet apps may evaluate a cell that starts with one of these as a
 * formula: = + - @ (and the full-width forms some locales accept), possibly
 * after leading spaces, or a tab / line break.
 */
export const FORMULA_START = /^(?:[\s　]*[=+\-@＝＋－＠]|[\t\r\n])/;

/**
 * One CSV cell: formula-looking text is prefixed with `'` so a spreadsheet
 * shows it as text (OWASP CSV injection), then quoted when it holds a quote,
 * delimiter or line break.
 */
export function csvCell(value: string | null | undefined): string {
  const text = value ?? "";
  const safe = FORMULA_START.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const CSV_HEADER = [
  "message_id",
  "created_at",
  "sender",
  "internal_note",
  "delivery_status",
  "content",
] as const;

/**
 * CSV with a UTF-8 byte-order mark so spreadsheet apps read Arabic text
 * correctly. CRLF line endings per RFC 4180.
 */
export function toExportCsv(data: ConversationExport): string {
  const rows = [
    CSV_HEADER.join(","),
    ...data.messages.map((m) =>
      [
        m.id,
        m.createdAt.toISOString(),
        m.senderType,
        isInternalNote(m) ? "yes" : "no",
        m.deliveryStatus,
        m.content,
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `﻿${rows.join("\r\n")}\r\n`;
}
