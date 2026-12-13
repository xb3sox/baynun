import type {
  GetObjectUrlInput,
  GetUploadUrlInput,
  ListObjectsInput,
} from "../lib/schema";

export interface StorageProviderStrategy {
  getUploadUrl: (data: GetUploadUrlInput) => Promise<{ url: string }>;
  getSignedUrl: (data: GetObjectUrlInput) => Promise<{ url: string }>;
  getPublicUrl: (data: GetObjectUrlInput) => Promise<{ url: string }>;
  getDeleteUrl: (data: GetObjectUrlInput) => Promise<{ url: string }>;
  /** Every object path under `prefix` (all pages). */
  listObjects: (data: ListObjectsInput) => Promise<{ paths: string[] }>;
  /** Deletes one object; deleting a missing object succeeds. */
  deleteObject: (data: GetObjectUrlInput) => Promise<void>;
}
