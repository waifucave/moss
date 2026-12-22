import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export function packageApp(label: string, cmd: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  console.log(`release/build: ${label}…`);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env, stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} failed (exit ${code ?? signal})`));
    });
  });
}

// The helper is complete before signing starts. Never move outputs or tear down
// the shared stage while either builder is still using it, even on failure.
export async function packageLocalApps(code: () => Promise<void>, ready: () => boolean, moss: () => Promise<void>): Promise<void> {
  let finished = false;
  const first = code().finally(() => { finished = true; });
  const second = async () => {
    while (!ready()) {
      if (finished) {
        await first;
        throw new Error("MOSS Code did not finish staging the host helper");
      }
      await sleep(100);
    }
    await moss();
  };
  const results = await Promise.allSettled([first, second()]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

// A guard invocation normally takes up to 500 paths. Keep the same argv budget
// and feed four independent groups to the guard. Wait for every exit status.
export function localGuardCommand(guard: string, files: string[]): string[] {
  if (files.length <= 125) return [guard, "artifacts", ...files];
  return ["/bin/bash", "-c", `
    guard=$1
    shift
    pids=()
    while (( $# )); do
      "$guard" artifacts "\${@:1:125}" &
      pids+=("$!")
      if (( $# <= 125 )); then break; fi
      shift 125
    done
    result=0
    for pid in "\${pids[@]}"; do wait "$pid" || result=1; done
    exit "$result"
  `, "scan", guard, ...files];
}
