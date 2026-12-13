import * as z from "zod";

export const workspaceIdSchema = z
  .string()
  .trim()
  .min(1, "workspaceId is required");

export class DomainException extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DomainException";
    this.code = code;
  }
}

export class UnscopedTenantVectorQueryError extends DomainException {
  constructor(message = "Vector query missing required workspaceId") {
    super("vector.unscoped_tenant_query", message);
    this.name = "UnscopedTenantVectorQueryError";
  }
}

export class ParserUnsupportedFormatError extends DomainException {
  constructor(contentType: string) {
    super(
      "parser.unsupported_format",
      `Unsupported content type: ${contentType}`,
    );
    this.name = "ParserUnsupportedFormatError";
  }
}

export class ParserDecompressionBombError extends DomainException {
  constructor(message = "Document exceeds safe uncompressed size limit") {
    super("parser.decompression_bomb", message);
    this.name = "ParserDecompressionBombError";
  }
}

export class ParserTableRowLimitError extends DomainException {
  constructor(limit: number) {
    super("parser.table_row_limit", `File exceeds ${limit} row limit`);
    this.name = "ParserTableRowLimitError";
  }
}

export class ParserTimeoutError extends DomainException {
  constructor(message = "Document parsing timed out") {
    super("parser.timeout", message);
    this.name = "ParserTimeoutError";
  }
}

export class EmbeddingProviderError extends DomainException {
  constructor(message: string) {
    super("embedding.provider_error", message);
    this.name = "EmbeddingProviderError";
  }
}

export function assertWorkspaceId(workspaceId: string): string {
  const parsed = workspaceIdSchema.safeParse(workspaceId);
  if (!parsed.success) {
    throw new UnscopedTenantVectorQueryError();
  }
  return parsed.data;
}
