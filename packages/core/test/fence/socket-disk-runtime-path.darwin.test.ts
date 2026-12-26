// The runtime's REAL spawn path with the socket disk's per-command answer, on macOS, with NO disk attached (the rows that attach one are in socket-disk.darwin.test.ts, runner only): a session in the
// runtime's Worker runs a Bash command under the real Seatbelt, and the host's `sandboxFor` answers for it. These rows prove the helper is the real path (the runtime's own checks of a socket root
// are what refuse a command below), so the live rows that use it can be read as the runtime's verdicts and not a hand-built profile's.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashThroughRuntime } from "../helpers/runtime-bash";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "rp-"))); made.push(d); return d; };

// Runs only in CI (a GitHub-hosted job): it starts the runtime, which is not run on the owner's own Mac by a test. The helper gives it a throwaway HOME and TMPDIR, but a row that starts the runtime stays out of local runs.
describe.if(process.platform === "darwin" && process.env.CI === "true")("the runtime's real spawn path, with a per-command answer", () => {
  test("a command runs under the session's sandbox (it can write in its folder and not elsewhere), and the host's answer is the one applied", async () => {
    const cwd = temp(), outside = temp();
    const asked: string[] = [];
    const r = await bashThroughRuntime({
      cwd,
      sandbox: { enabled: true, filesystem: { allowWrite: [cwd] } },
      sandboxFor: (async () => { asked.push("asked"); return { enabled: true, filesystem: { allowWrite: [cwd] } }; }) as never,
      command: `touch "${cwd}/in" && echo inside-ok; touch "${outside}/out" 2>/dev/null && echo outside-ok || echo outside-refused`,
    });
    expect(r.isError, r.result).toBe(false);
    expect(asked).toEqual(["asked"]);
    expect(r.result).toContain("inside-ok");
    expect(r.result).toContain("outside-refused");
  }, 90_000);

  test("a Unix socket root on the same disk as a place the command can write is refused by the runtime's own device check, with its reason, and the command is not run", async () => {
    const cwd = temp(), notAVolume = join(temp(), "root");
    mkdirSync(notAVolume);
    const r = await bashThroughRuntime({
      cwd,
      sandbox: { enabled: true, filesystem: { allowWrite: [cwd] } },
      sandboxFor: (async () => ({ enabled: true, filesystem: { allowWrite: [cwd, notAVolume] }, unixSocketRoots: [notAVolume] })) as never,
      command: `echo should-not-run`,
    });
    expect(r.isError).toBe(true);
    expect(r.result).not.toContain("should-not-run");
    expect(r.result).toContain("sandbox.unixSocketRoots:");
    expect(r.result).toContain("lies on the same disk as a socket folder"); // the runtime's own device check (`checkSocketRootDevices`) ran
  }, 90_000);

  test("a bot's conversation (allowUnsandboxedCommands on in its session) with the socket disk's hook and no disk yet: the command runs, sandboxed, as with the feature off", async () => {
    const { socketDiskCommandSandbox } = await import("../../src/fence/socket-disk/hook");
    const { SocketDisks } = await import("../../src/fence/socket-disk/disks");
    const cwd = temp();
    const noDisks = new SocketDisks({ home: temp(), ops: { guiSession: async () => false, create: async () => undefined, attach: async () => undefined, detach: async () => undefined, attached: async () => [] } });
    const conv = () => ({ enabled: true, allowUnsandboxedCommands: true, filesystem: { allowWrite: [cwd] } }) as never;
    const hook = socketDiskCommandSandbox({ disks: noDisks, home: temp() })({ id: "s", scratch: cwd, bot: "luna" }, conv)!;
    // Check what the sandbox does even on runtimes that omit the routine sandbox label.
    const outside = temp();
    const r = await bashThroughRuntime({ cwd, sandbox: conv(), sandboxFor: hook.sandboxFor as never, sandboxForEnded: hook.ended as never,
      command: `touch "${cwd}/in" && echo ran-in-the-conversation; touch "${outside}/out" 2>/dev/null && echo outside-ok || echo outside-refused` });
    expect(r.isError, r.result).toBe(false);
    expect(r.result).toContain("ran-in-the-conversation");
    expect(r.result).toContain("outside-refused");
    expect(r.result).not.toContain("outside-ok");
  }, 90_000);
});
