// One profile operation or a series of pool file opens per worker. CreateProcess itself can block before
// Bun.spawn returns its asynchronous process handle on a busy Windows disk.
import { openLeaseHandle } from "./win-sandbox";
export interface ProfileRequest {
  launcher: string;
  args: string[];
  env: Record<string, string>;
  deadline: number;
}
export interface ProfileResult { code: number; stdout: string; stderr: string }
declare const self: {
  onmessage: ((e: { data: ProfileRequest | { lockPath: string } }) => void) | null;
  postMessage(m: bigint | ProfileResult | { ready: true }): void;
};

async function run({ launcher, args, env, deadline }: ProfileRequest): Promise<ProfileResult> {
  if (args[0] !== "profile" || (args[1] !== "grant" && args[1] !== "status")) throw new Error("Expected a profile operation");
  if (Date.now() >= deadline) throw new Error("Profile operation timed out");
  const child = Bun.spawn([launcher, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env });
  const timer = setTimeout(() => { try { child.kill(); } catch { /* exited */ } }, Math.max(0, deadline - Date.now()));
  try {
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
  self.onmessage = null;
  void run(data).then(r => self.postMessage(r), () => self.postMessage({ code: 1, stdout: "", stderr: "The Windows profile operation failed." }));
};
self.postMessage({ ready: true });
