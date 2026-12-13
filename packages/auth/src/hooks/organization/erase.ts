/**
 * Issue #76: deleting a workspace erases its data (rows, stored objects) and
 * writes an audit event that outlives it. That work lives in `@workspace/api`
 * (storage, audit chain), which depends on this package, so the API registers
 * it here at startup. Without a registered eraser a workspace delete is
 * refused: it never runs half-done.
 */
export interface WorkspaceEraseRequest {
  workspaceId: string;
  /** The user deleting the workspace (an owner: Better Auth checked it). */
  actorUserId: string;
  /** The delete request's headers, for the audit event's IP and user agent. */
  headers?: Headers;
}

export type WorkspaceEraser = (request: WorkspaceEraseRequest) => Promise<void>;

let workspaceEraser: WorkspaceEraser | null = null;

export const registerWorkspaceEraser = (eraser: WorkspaceEraser) => {
  workspaceEraser = eraser;
};

export const getWorkspaceEraser = (): WorkspaceEraser | null => workspaceEraser;
