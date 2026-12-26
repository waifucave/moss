// On Windows the SDK supplies the isolated worker for both exec and Workflow.
// The worker runs JavaScript only. Each tool it requests still runs through the
// session's own checks, including the decision to run a command as the person.
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { runtimeAtLeast, runtimeVersionForGate } from "./versions";

/** Whether the Windows host has both halves of the worker. Other systems keep
 *  their existing availability checks. Load the runtime only on Windows. */
export function scriptWorkerAvailable(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return true;
  if (process.platform !== "win32" || !runtimeAtLeast(runtimeVersionForGate(RUNTIME_VERSION), "0.0.160")) return false;
  try {
    const worker = require("@waifucave/clover-agent-runtime/workflow-worker") as { windowsWorkerConfined?: () => boolean };
    const runtime = require("@waifucave/clover-agent-runtime") as typeof import("@waifucave/clover-agent-runtime");
    return typeof worker.windowsWorkerConfined === "function" && runtime.execCellAvailable();
  } catch { return false; }
}
