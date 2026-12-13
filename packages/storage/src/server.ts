import { strategy } from "./providers";

export const {
  getUploadUrl,
  getSignedUrl,
  getPublicUrl,
  getDeleteUrl,
  listObjects,
  deleteObject,
} = strategy;

export * from "./lib/schema";
