import { S3Client } from "@aws-sdk/client-s3";

import { env } from "../../env";

let s3Instance: S3Client | null = null;

export const s3 = () => {
  s3Instance ??= new S3Client({
    // Checksums only where S3 requires them. The SDK's default adds
    // `x-amz-checksum-*` parameters to presigned URLs (an upload URL even
    // carries the CRC32 of an empty body), which S3-compatible stores such as
    // the GCS XML API do not implement (#134).
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    forcePathStyle: true,
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });

  return s3Instance;
};
