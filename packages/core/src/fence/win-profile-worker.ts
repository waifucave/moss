// One profile operation at a time, a series of pool file opens, or the engine's short system helpers (`HelperRequest`, any
// number at once). CreateProcess itself can block before Bun.spawn returns its asynchronous process handle on a busy
// Windows disk (9.8 s in one hold of a runner), so none of them starts on the engine's main thread.
import { openLeaseHandle } from "./win-sandbox";
export interface ProfileRequest {
  launcher: string;
  args: string[];
  env: Record<string, string>;
  deadline: number;
}
/** One run of a program for `runHelper` (win-profile.ts): `id` names its answer. */
export interface HelperRequest { helper: number; argv: string[]; env: Record<string, string>; stdin?: string; deadline: number }
export interface HelperReply { helper: number; result: ProfileResult }
/** `timedOut`: the program ran past its time and was ended, or no answer came in time; its `code` alone doesn't say so. */
export interface ProfileResult { code: number; stdout: string; stderr: string; timedOut?: true }
declare const self: {
  onmessage: ((e: { data: ProfileRequest | HelperRequest | { lockPath: string } }) => void) | null;
  postMessage(m: bigint | ProfileResult | HelperReply | { ready: true }): void;
};

async function run({ launcher, args, env, deadline }: ProfileRequest): Promise<ProfileResult> {
  if (args[0] !== "profile" || (args[1] !== "grant" && args[1] !== "status")) throw new Error("Expected a profile operation");
  if (Date.now() >= deadline) throw new Error("Profile operation timed out");
  return spawnToEnd([launcher, ...args], env, undefined, deadline);
}

/** The program run to its end, killed at the deadline. Its end is its own exit, never the end of its output: Windows hands
 *  every program started at that moment, on any thread of the engine, this one's end of the pipes too, so a command that
 *  runs for minutes would keep them open. What an ended program wrote is in the pipe already: it is read until none comes. */
async function spawnToEnd(argv: string[], env: Record<string, string>, stdin: string | undefined, deadline: number): Promise<ProfileResult> {
  const child = Bun.spawn(argv, { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* exited */ } }, Math.max(0, deadline - Date.now()));
  try {
    const out = readAsItComes(child.stdout);
    const err = readAsItComes(child.stderr);
    if (stdin !== undefined && child.stdin) { child.stdin.write(stdin); await child.stdin.end(); }
    const code = await child.exited;
    return { code, stdout: await out.rest(), stderr: await err.rest(), ...(timedOut ? { timedOut } : {}) };
  } catch (error) {
    try { child.kill(); } catch { /* exited */ }
    throw error;
  } finally { clearTimeout(timer); }
}

const QUIET_LOOKS = 3;
const QUIET_LOOK_MS = 20;
function readAsItComes(stream: ReadableStream<Uint8Array>): { rest(): Promise<string> } {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let ended = false;
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      chunks.push(value);
    }
  })().catch(() => undefined).then(() => { ended = true; });
  return {
    async rest() {
      let quiet = 0;
      for (let seen = chunks.length; !ended && quiet < QUIET_LOOKS; seen = chunks.length) {
        await Promise.race([reading, new Promise((r) => setTimeout(r, QUIET_LOOK_MS))]);
        quiet = chunks.length === seen ? quiet + 1 : 0;
      }
      if (!ended) void reader.cancel().catch(() => undefined);
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

self.onmessage = ({ data }) => {
  if ("lockPath" in data) {
    self.postMessage(openLeaseHandle(data.lockPath));
    return;
  }
  if ("helper" in data) {
    const { helper, argv, env, stdin, deadline } = data;
    void spawnToEnd(argv, env, stdin, deadline)
      .catch((e: unknown): ProfileResult => ({ code: 1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }))
      .then((result) => self.postMessage({ helper, result }));
    return;
  }
  void run(data).then(r => self.postMessage(r), () => self.postMessage({ code: 1, stdout: "", stderr: "The Windows profile operation failed." }));
};
self.postMessage({ ready: true });
