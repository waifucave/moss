// MossExecTools as the daemon builds it: the local starter of this OS and the session's sandbox from the agent manager (the settings a MOSS
// Code session in the same folder gets), a scratch folder per session for `TMPDIR`, and the engine-owned folder the table's kits keep their
// output files in (`<MOSS home>/run/exec-tasks/<this engine start>`; an earlier start's folder is removed). This is the one place that knows
// which spawn is used:
//   * macOS and Linux: the agent runtime's own sandboxed run (`runtimeLocalStarter`);
//   * Windows: MOSS's fenced spawner (`fencedLocalStarter`), the one a MOSS Code session's Bash uses there.
import { mkdtempSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import type { MossExecTools } from "../contracts/exec-tools";
import { findGitBash, gitBashSourcesFor, lookAtShells } from "../fence/git-bash";
import { openEnv } from "../fence/open-env";
import { isOpenSandbox } from "../fence/open-level";
import type { FencedSpawner } from "../fence/spawn";
import { fencedLocalStarter, runtimeLocalStarter, type LocalStarter } from "./local";
import { createMossExecTools } from "./moss-exec-tools";

export interface ExecWiring {
  /** The MOSS home and the person's home. */
  mossHome: string;
  userHome: string;
  /** A session's command sandbox here (`AgentManager.execSandboxOf`): undefined when the session isn't here. */
  sandboxOf(sessionId: string): SandboxSettingsConfig | undefined;
  /** The folders it works in (`AgentManager.execRootsOf`). */
  rootsOf?(sessionId: string): readonly string[];
  /** Windows only: MOSS's fenced spawner and whose run it is. Without it the runtime's own sandbox is used. */
  windows?: { spawner: FencedSpawner; caller(session: string): Caller };
  log?(line: string): void;
}

/** MOSS's exec tools for the daemon. */
export function mossExecToolsFor(w: ExecWiring): MossExecTools & { /** How a session's command is started here, under its own sandbox. */ local: LocalStarter } {
  const temps = new Map<string, string>();
  const tempOf = (session: string): string => {
    let dir = temps.get(session);
    if (dir === undefined) {
      dir = mkdtempSync(join(tmpdir(), "moss-exec-"));
      temps.set(session, dir);
    }
    return dir;
  };
  const env = (session: string): Record<string, string> => {
    const out: Record<string, string> = {};
    if (isOpenSandbox(w.sandboxOf(session))) Object.assign(out, openEnv());
    else for (const [k, v] of Object.entries(process.env)) if (v !== undefined) out[k] = v;
    const tmp = tempOf(session);
    out["TMPDIR"] = tmp;
    if (process.platform === "win32") { out["TEMP"] = tmp; out["TMP"] = tmp; }
    return out;
  };
  const local: LocalStarter = w.windows !== undefined
    ? fencedLocalStarter({ spawner: w.windows.spawner, caller: w.windows.caller, env, sandbox: (session) => w.sandboxOf(session) })
    : runtimeLocalStarter({ settings: (session) => w.sandboxOf(session) as never, writable: (session) => [tempOf(session), ...(w.rootsOf?.(session) ?? [])], env, home: w.userHome, mossHome: w.mossHome });
  // The kits' output files: this engine start's own folder; what an earlier start left is removed, off the engine's path.
  const tasksBase = join(w.mossHome, "run", "exec-tasks");
  const tasksRoot = join(tasksBase, `${process.pid}-${Date.now().toString(36)}`);
  void (async () => {
    let old: string[] = [];
    try { old = await readdir(tasksBase); } catch { return; }
    for (const name of old) if (join(tasksBase, name) !== tasksRoot) await rm(join(tasksBase, name), { recursive: true, force: true }).catch(() => {});
  })();
  const tools = createMossExecTools({
    local, tasksRoot,
    // Windows: PowerShell by default; a command that names bash finds Git Bash by the fenced spawner's own lookup (the setting
    // `gitBashPath` in the MOSS home included), and without it is answered in one line.
    ...(w.windows === undefined ? {} : { gitBash: () => gitBashInstalled(w.mossHome) }),
    patch: { sandbox: (session) => { const s = w.sandboxOf(session.id); return s === undefined ? undefined : s.enabled === false ? { enabled: false } : { filesystem: { allowWrite: [...(s.filesystem?.allowWrite ?? []), tempOf(session.id)], denyWrite: [...(s.filesystem?.denyWrite ?? [])], denyRead: [...(s.filesystem?.denyRead ?? [])] } }; }, tempDir: tempOf, home: w.userHome },
    ...(w.log === undefined ? {} : { log: w.log }),
  });
  return {
    local,
    exec_command: (s, i, sig) => tools.exec_command(s, i, sig),
    write_stdin: (s, i, sig) => tools.write_stdin(s, i, sig),
    apply_patch: (s, i, sig) => tools.apply_patch(s, i, sig),
    close: async (session) => {
      await tools.close(session);
      const dir = temps.get(session);
      temps.delete(session);
      if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => { /* left for the OS's temp sweep */ });
    },
  };
}

/** Whether `findGitBash` finds Git Bash, with the files it looks for checked asynchronously (the engine's main thread never waits on a
 *  folder): the places it would look at are listed first, then checked, then the lookup runs again on what is there. */
async function gitBashInstalled(mossHome: string): Promise<boolean> {
  // The setting and the registry are read once for both lookups (the registry's answer is the fence's own, kept for a while).
  const live = gitBashSourcesFor(mossHome);
  const setting = (() => { try { return live.setting(); } catch { return undefined; } })();
  const registry = (() => { try { return live.registry(); } catch { return []; } })();
  const sources = { setting: () => setting, registry: () => registry };
  await lookAtShells(process.env, sources);
  return findGitBash(process.env, undefined, sources) !== null;
}
