import { organization } from "./organization";
import { user } from "./user";

export const hooks = {
  organization,
  user,
} as const;

export {
  registerWorkspaceEraser,
  type WorkspaceEraseRequest,
  type WorkspaceEraser,
} from "./organization/erase";
