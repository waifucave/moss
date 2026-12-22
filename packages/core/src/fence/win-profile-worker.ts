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
export interface ProfileResult { code: number; stdout: string; stderr: string }
declare const self: {
  onmessage: ((e: { data: ProfileRequest | HelperRequest | { lockPath: string } }) => void) | null;
  postMessage(m: bigint | ProfileResult | HelperReply | { ready: true }): void;
};

async function run({ launcher, args, env, deadline }: ProfileRequest): Promise<ProfileResult> {
  if (args[0] !== "profile" || (args[1] !== "grant" && args[1] !== "status")) throw new Error("Expected a profile operation");
  if (Date.now() >= deadline) throw new Error("Profile operation timed out");
  return spawnToEnd([launcher, ...args], env, undefined, deadline);
}

/** The program run to its end, killed at the deadline. */
async function spawnToEnd(argv: string[], env: Record<string, string>, stdin: string | undefined, deadline: number): Promise<ProfileResult> {
  const child = Bun.spawn(argv, { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env });
  const timer = setTimeout(() => { try { child.kill(); } catch { /* exited */ } }, Math.max(0, deadline - Date.now()));
  try {
    if (stdin !== undefined && child.stdin) { child.stdin.write(stdin); await child.stdin.end(); }
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, stdout, stderr };
  } catch (error) {
    try { child.kill(); } catch { /* exited */ }
    throw error;
  } finally { clearTimeout(timer); }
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
