// Live Seatbelt rows: ONE sandboxed process runs every step and prints one line per step, so the cost of a row no longer grows with its
// list (a spawn per sample timed out on a loaded runner, and the write that was running when the bound hit was read as "refused").
// A process that ends by the bound, by a signal or without printing every step's line is an error ("timed out"), never a refusal.
import { spawnSync } from "node:child_process";

export interface Step { id: string; script: string; args?: string[] }
export interface Done { status: number; out: string }

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const BOUND_MS = 120_000;

/** The one shell script that runs every step and prints one line per step (`id`, exit status, stdout), as `sandboxedBatch` runs it; a row that runs it some other way (through the runtime's own Bash tool) uses it too. */
export function batchScript(steps: readonly Step[]): string {
  return [
    'run() { id=$1; script=$2; shift 2; out=$(sh -c "$script" sh "$@" 2>/dev/null); st=$?; printf "%s\\t%s\\t%s\\n" "$id" "$st" "$(printf %s "$out" | tr "\\n" " ")"; }',
    ...steps.map((s) => `run ${quote(s.id)} ${quote(s.script)} ${(s.args ?? []).map(quote).join(" ")}`),
  ].join("\n");
}

/** What the script printed, by step; a step with no line is an error (the process was stopped part-way), never a refusal. */
export function parseBatch(stdout: string, steps: readonly Step[], stderr = ""): Record<string, Done> {
  const out: Record<string, Done> = {};
  for (const line of stdout.split("\n")) {
    const [id, st, ...rest] = line.split("\t");
    if (id !== undefined && id !== "" && st !== undefined) out[id] = { status: Number(st), out: rest.join("\t").trim() };
  }
  const missing = steps.filter((s) => out[s.id] === undefined).map((s) => s.id);
  if (missing.length > 0) throw new Error(`the sandboxed batch printed no line for ${missing.join(", ")} (stderr: ${stderr.slice(0, 200)})`);
  return out;
}

/** Runs `steps` in order under `sandbox-exec -p profile`, in one shell; each is `sh -c script sh args…` with its exit status and stdout kept. */
export function sandboxedBatch(profile: string, steps: readonly Step[], boundMs = BOUND_MS): Record<string, Done> {
  const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", batchScript(steps)], { encoding: "utf8", timeout: boundMs, killSignal: "SIGKILL" });
  if (r.error !== undefined || r.signal !== null) throw new Error(`the sandboxed batch timed out or was killed (${r.error?.message ?? r.signal}) after ${boundMs} ms: it says nothing about any step`);
  return parseBatch(r.stdout, steps, r.stderr);
}
