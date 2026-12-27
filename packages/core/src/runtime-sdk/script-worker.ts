// On Windows the SDK supplies the isolated worker for both exec and Workflow.
// The worker runs JavaScript only. Each tool it requests still runs through the
// session's own checks, including the decision to run a command as the person.
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { runtimeAtLeast, runtimeVersionForGate } from "./versions";

/** First release with both the AppContainer launcher and the worker's token check. */
const WINDOWS_SCRIPT_RUNTIME_MIN = "0.0.161";

function installedWindowsWorker(): boolean {
  if (process.platform !== "win32") return false;
  const worker = require("@waifucave/clover-agent-runtime/workflow-worker") as typeof import("@waifucave/clover-agent-runtime/workflow-worker");
  const runtime = require("@waifucave/clover-agent-runtime") as typeof import("@waifucave/clover-agent-runtime");
  return typeof worker.windowsWorkerConfined === "function" && runtime.execCellAvailable();
}

/** Leave other systems' existing checks alone. A missing worker keeps normal tools available. */
export function scriptWorkerAvailable(platform: NodeJS.Platform = process.platform, probe = installedWindowsWorker): boolean {
  if (platform !== "win32") return true;
  if (!runtimeAtLeast(runtimeVersionForGate(RUNTIME_VERSION), WINDOWS_SCRIPT_RUNTIME_MIN)) return false;
  try { return probe(); } catch { return false; }
}
