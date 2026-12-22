// `cli.path.get` and `cli.path.set`: the "Use moss in the terminal" switch in the person's apps (and `moss`).
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import { handler, type MethodHandler } from "../rpc/handler";
import type { CliPathHandler } from "./index";

export function cliPathMethods(h: CliPathHandler): Record<string, MethodHandler> {
  return {
    [SESSIONS_METHODS.cliPathGet.name]: handler(SESSIONS_METHODS.cliPathGet, () => h.get()),
    [SESSIONS_METHODS.cliPathSet.name]: handler(SESSIONS_METHODS.cliPathSet, (p) => h.set(p.on)),
  };
}
