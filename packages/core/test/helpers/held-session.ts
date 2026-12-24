import { readFileSync, writeFileSync } from "node:fs";

/** A saved session's lock as the live process `pid` writes it: on Linux with that process's identity, without which a lock there is never
 *  taken over, whether its writer still runs or not. */
export function holdSession(transcript: string, pid: number): void {
  const processIdentity = process.platform !== "linux" ? undefined : {
    bootId: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    startTicks: readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]!,
  };
  writeFileSync(transcript.replace(/\.jsonl$/, ".lock"), JSON.stringify({ pid, startTimeMs: Date.now(), ...(processIdentity === undefined ? {} : { processIdentity }) }));
}
