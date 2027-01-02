// Where the agent runtime keeps a session's temp folder (its commands' `TMPDIR`), by name alone: nothing is made here. The
// runtime decides the name; this asks it. A program puts its Unix sockets into `TMPDIR`, and a socket's whole path may have 103
// bytes on macOS and 107 on Linux, so the runtime keeps the folder's own path short: `<base>/moss-<uid>/<project>/<session>`,
// the last two being short hashes.
//
// Up to runtime 0.0.170 it was `<base>/moss-<uid>/moss-<uid>/<the project's path>/<session id>`. A folder of that form stays
// where it is when MOSS is updated, so whoever looks for a session's files looks in both (`tempPlacesOf`).
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import * as runtime from "@waifucave/clover-agent-runtime";
import { CORE_BRAND } from "./brand";

type TempPath = (o: { tempProjectKey: string; backendUuid: string; env: Record<string, string>; brand: { envPrefix: string; tempRootName: string } }) => string;

/** The folder of session `id`, started in the folder with this key, under `base`. */
export function sessionTempUnder(base: string, tempProjectKey: string, id: string): string {
  const named = (runtime as unknown as { sessionTempPath?: TempPath }).sessionTempPath;
  // (The runtime takes no other id than these, and never made a folder for one.)
  if (named !== undefined && /^[A-Za-z0-9-]+$/.test(id)) return named({ tempProjectKey, backendUuid: id, env: { [`${CORE_BRAND.envPrefix}TMPDIR`]: base }, brand: CORE_BRAND });
  const who = `${CORE_BRAND.tempRootName}-${process.getuid?.() ?? userInfo().username}`;
  return join(base, who, who, tempProjectKey, id);
}

/** Every place a session's temp folders can lie, given one of them: the folder that holds the projects' folders, and the session's
 *  name in each. The newest form first, then the one up to runtime 0.0.170. */
export function tempPlacesOf(temp: string, id: string): { top: string; name: string }[] {
  const top = dirname(dirname(temp));
  return [{ top, name: basename(temp) }, { top: join(top, basename(top)), name: id }];
}
