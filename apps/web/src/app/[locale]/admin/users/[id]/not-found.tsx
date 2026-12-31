import { pathsConfig } from "~/config/paths";
import { RecordNotFound } from "~/modules/admin/users/table/record-states";

export default function NotFound() {
  return <RecordNotFound kind="user" href={pathsConfig.admin.users.index} />;
}
