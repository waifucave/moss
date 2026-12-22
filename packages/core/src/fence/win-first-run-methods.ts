// `sandbox.state` and `sandbox.setup`: the person's apps ask where the Windows sandbox stands and press its one button.
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import { handler, type MethodHandler } from "../rpc/handler";
import type { FirstRunService } from "./win-first-run";

export function firstRunMethods(service: FirstRunService): Record<string, MethodHandler> {
  return {
    [SESSIONS_METHODS.sandboxState.name]: handler(SESSIONS_METHODS.sandboxState, () => service.stateLater()),
    [SESSIONS_METHODS.sandboxSetup.name]: handler(SESSIONS_METHODS.sandboxSetup, () => service.start()),
  };
}
