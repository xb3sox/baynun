export interface Workspace {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface WorkspaceRequests {
  readonly listWorkspaces: () => Promise<readonly Workspace[]>;
  /** An address nobody uses yet, made from the name. */
  readonly getSlug: (name: string) => Promise<string>;
  readonly createWorkspace: (input: {
    name: string;
    slug: string;
  }) => Promise<Workspace>;
  readonly renameWorkspace: (id: string, name: string) => Promise<void>;
}

/** What earlier tries already did. One object per form, changed in place. */
export interface WorkspaceProgress {
  workspace: Workspace | null;
  /** Every address asked for: a lost answer may still have made one. */
  readonly slugs: { readonly slug: string; readonly name: string }[];
}

export const newWorkspaceProgress = (): WorkspaceProgress => ({
  workspace: null,
  slugs: [],
});

/**
 * Makes the workspace once. An address belongs to one workspace only, so when
 * an answer is lost the person's own list tells whether it was made.
 */
export async function createWorkspaceOnce(
  requests: WorkspaceRequests,
  progress: WorkspaceProgress,
  name: string,
): Promise<Workspace> {
  if (!progress.workspace && progress.slugs.length > 0) {
    progress.workspace = await findMade(requests, progress);
  }
  if (!progress.workspace) {
    const slug =
      progress.slugs.find((tried) => tried.name === name)?.slug ??
      (await requests.getSlug(name));
    if (!progress.slugs.some((tried) => tried.slug === slug)) {
      progress.slugs.push({ slug, name });
    }
    try {
      progress.workspace = await requests.createWorkspace({ name, slug });
    } catch (error) {
      const made = await findMade(requests, progress).catch(() => null);
      if (!made) {
        if (isAddressTaken(error)) forget(progress, slug);
        throw error;
      }
      progress.workspace = made;
    }
  }

  const { workspace } = progress;
  if (workspace.name === name) return workspace;
  // Its name was changed on the form after it was made.
  await requests.renameWorkspace(workspace.id, name);
  progress.workspace = { ...workspace, name };
  return progress.workspace;
}

async function findMade(
  requests: WorkspaceRequests,
  progress: WorkspaceProgress,
): Promise<Workspace | null> {
  const workspaces = await requests.listWorkspaces();
  const tried = new Set(progress.slugs.map(({ slug }) => slug));
  return workspaces.find(({ slug }) => tried.has(slug)) ?? null;
}

function forget(progress: WorkspaceProgress, slug: string) {
  const index = progress.slugs.findIndex((tried) => tried.slug === slug);
  progress.slugs.splice(index, 1);
}

/** Somebody else took the address between asking for it and using it. */
function isAddressTaken(error: unknown): boolean {
  const code = errorCode(error);
  return (
    code === "ORGANIZATION_ALREADY_EXISTS" ||
    code === "ORGANIZATION_SLUG_ALREADY_TAKEN"
  );
}

/** The code in an answer of the auth client or of our own API. */
export function errorCode(error: unknown): string | null {
  for (const part of [error, field(error, "error"), field(error, "cause")]) {
    const code = field(part, "code");
    if (typeof code === "string") return code;
  }
  return null;
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.entries(value).find(([key]) => key === name)?.[1]
    : undefined;
}
