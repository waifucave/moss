import { stat } from "node:fs/promises";

// `moss-core sandbox first-run --owner <SID> [--log <file>] [--force]`: the elevated step the app's setup button runs (fence/win-first-run.ts has the
// logic; this is the machine's side of it). Run from the installed engine, it puts the protected copy in the person's folder and runs that copy's
// `sandbox setup`, so nothing is typed by the person.
export async function runSandboxFirstRun(rest: readonly string[]): Promise<number> {
  const core = await import("@waifucave/moss-core");
  const arch = core.srtWinArch();
  return core.runFirstRun(rest, {
    elevated: async () => {
      try { return (await Bun.spawn([...core.NET_SESSION_PROBE], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, env: core.minimalChildEnv() }).exited) === 0; } catch { return false; }
    },
    selfPath: process.execPath,
    programFiles: process.env.ProgramFiles ?? "C:\\Program Files",
    problemOf: (p) => core.launcherProblem(p, arch),
    waitForGo: (owner, token) => core.waitAtGate(core.windowsMarks(owner), token),
    // The person's profile by their SID (ProfileList): an administrator may have answered the prompt for them. Unknown counts as "has notes".
    hasLauncherNotes: async (owner) => {
      try {
        const p = Bun.spawn([...core.profileQueryArgs(owner)], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, env: core.minimalChildEnv() });
        const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
        const profile = code === 0 ? core.sandboxProfileImagePath(out) : null;
        if (profile === null) return true;
        return await stat(core.launcherStore(profile)).then(() => true, (e: NodeJS.ErrnoException) => e.code !== "ENOENT");
      } catch { return true; }
    },
    runSetup: async (engine, flags, say) => {
      const proc = Bun.spawn([engine, "sandbox", "setup", ...flags], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: process.env });
      const pump = async (s: ReadableStream<Uint8Array>): Promise<void> => {
        const text = await new Response(s).text();
        for (const line of text.split(/\r?\n/)) if (line !== "") say(line);
      };
      await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
      return proc.exited;
    },
    say: (line) => console.log(line),
  });
}
