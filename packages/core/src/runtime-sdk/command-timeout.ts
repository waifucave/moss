import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { runtimeAtLeast, runtimeVersionForGate } from "./versions";

/** Only at the two calls into the runtime sandbox. Before 0.0.156 it always arms a timer,
 *  so zero would kill the command immediately. Keep its longest delay until the pin moves. */
export function runtimeCommandTimeoutMs(timeoutMs: number, version = runtimeVersionForGate(RUNTIME_VERSION)): number {
  return timeoutMs === 0 && !runtimeAtLeast(version, "0.0.156") ? 2_147_483_647 : timeoutMs;
}
