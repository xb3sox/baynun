import { S3Client } from "@aws-sdk/client-s3";

import { DEFAULT_REGION } from "@workspace/shared/schema";

import { env } from "../../env";
import { getStorageEndpoint } from "../../region";

import type { Region } from "@workspace/shared/schema";

const s3Instances = new Map<Region, S3Client>();

/**
 * The S3 client for an organisation's data region (#659). Only `ksa` is
 * configured; any other region throws until its endpoint is set.
 */
export const s3 = (region: Region = DEFAULT_REGION) => {
  const existing = s3Instances.get(region);
  if (existing) return existing;

  const client = new S3Client({
    // Checksums only where S3 requires them. The SDK's default adds
    // `x-amz-checksum-*` parameters to presigned URLs (an upload URL even
    // carries the CRC32 of an empty body), which S3-compatible stores such as
    // the GCS XML API do not implement (#134).
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    forcePathStyle: true,
    region: env.S3_REGION,
    endpoint: getStorageEndpoint(region),
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
  s3Instances.set(region, client);
  return client;
};
