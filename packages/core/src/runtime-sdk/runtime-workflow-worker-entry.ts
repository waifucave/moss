// WS-23: the RUNTIME's workflow worker, run from `moss-core`. An embedded session's Workflow tool
// spawns `<command> --bridge` under the seatbelt (`embedded.ts`'s `runtimeWorkflowWorkerCommand`):
// compiled, `moss-core __runtime-workflow-worker --bridge`, which `cli/src/main.ts` routes here;
// in dev and tests, `bun <this file> __runtime-workflow-worker --bridge`, which self-executes below.
//
// NOT the daemon's own workflow worker (`workflows/subprocess-entry.ts`, argv `__workflow-worker`):
// the runtime's worker speaks the runtime's bridge (`workflowWorkerMain`, R5-15), a different program.
import * as worker from "@waifucave/clover-agent-runtime/workflow-worker";
import { guardScriptProcess } from "../security/no-macros";
import { refuseUnlessKeychainSandboxed, WORKER_NOT_SANDBOXED_EXIT_CODE } from "../workflows/sandbox-guard";

/** The SDK checks the running process's token, child policy and job, never its launch arguments. */
export function inWindowsScriptWorker(): boolean {
  if (process.platform !== "win32") return false;
  try { return (worker as { windowsWorkerConfined?: () => boolean }).windowsWorkerConfined?.() === true; }
  catch { return false; }
}

/** Run the runtime's workflow worker on this process's stdio, then exit with its code. */
export async function runRuntimeWorkflowWorker(): Promise<never> {
  // WS-27: before `workflowWorkerMain` reads stdin — see `workflows/sandbox-guard.ts`.
  if (process.platform === "win32") {
    if (!inWindowsScriptWorker()) {
      process.stderr.write("moss-core: the runtime workflow worker refuses to run outside its Windows AppContainer.\n");
      process.exit(WORKER_NOT_SANDBOXED_EXIT_CODE);
    }
  } else refuseUnlessKeychainSandboxed("runtime workflow worker");
  let code: number;
  try {
    // No Bun macro in any thread, and no thread (security/no-macros.ts), before the model's workflow runs.
    await guardScriptProcess("the runtime workflow worker");
    code = await worker.workflowWorkerMain(process.argv, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
  } catch (err) {
    process.stderr.write(`moss-core: fatal (runtime workflow worker): ${err instanceof Error ? err.message : String(err)}\n`);
    code = 1;
  }
  process.exit(code);
}

// `void`, not a top-level await: the barrel imports this module, and a TLA would make every importer async.
if (import.meta.main) void runRuntimeWorkflowWorker();
