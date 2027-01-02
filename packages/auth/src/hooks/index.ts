import { organization } from "./organization";
import { user } from "./user";

export const hooks = {
  organization,
  user,
} as const;

export {
  registerTeamChangeRecorder,
  type TeamChange,
  type TeamChangeRecorder,
} from "./organization/audit";
export {
  registerChatReleaser,
  releaseChats,
  type ChatRelease,
  type ChatReleaser,
} from "./organization/release";
export {
  registerWorkspaceEraser,
  type WorkspaceEraseRequest,
  type WorkspaceEraser,
} from "./organization/erase";
