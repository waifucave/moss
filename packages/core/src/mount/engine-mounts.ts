// THE ENGINE'S MOUNTS, WIRED (lane XC's engine slice 2): the one `MountManager` of this engine, fed by the computer
// registry: a computer paired, unpaired, renamed, coming on or going off reaches `computersChanged` (a mount of one gone
// or off ends; an unavailable one is tried again at the next command); this computer no longer being main ends every
// mount (its bots stop here; the new main mounts at its bots' first command).
// What this computer can have (`supportHere`): read before every command, so a helper installed later counts.
//   * Linux: Form A needs the runtime's per-command callback (clover-sdk PR 107) and `moss-mount` with a bubblewrap
//     path the runtime and the launcher both accept; until that runtime is pinned, none.
//   * macOS: the session-scoped NFS helper (lane FS), none until it is built and shipped.
//   * Windows: WinFsp in the pool account's session (lane FS's later slice), none for now.
import type { ComputerView, Os } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { LiveMounts } from "../fence/live-mounts";
import { MountManager, type MountStarter, type MountSupport } from "./manager";

export interface EngineMountsOptions {
  os: Os;
  registry: { list(): readonly ComputerView[]; self(): ComputerView; watch(fn: () => void): Unsubscribe };
  live: LiveMounts;
  support: () => MountSupport;
  starter?: MountStarter;
  uid?: number;
  log?: (line: string) => void;
}

/** Why this computer has no live folder now, until each OS's way lands (the line is for the log, never the bot). */
export function supportHere(os: Os, o: { linuxLauncher?: { mossMount: string; bwrap: string }; macosHelper?: string }): MountSupport {
  if (os === "linux") return o.linuxLauncher !== undefined ? { scope: "command" } : { none: "the agent runtime can't hand a command a mount launcher yet" };
  if (os === "macos") return o.macosHelper !== undefined ? { scope: "session" } : { none: "no mount helper for macOS yet" };
  return { none: "no mount helper for Windows yet" };
}

/** This computer's support now: the one place both the manager and the bots' prompt read it. */
export function thisComputerMountSupport(os: Os): MountSupport {
  return supportHere(os, {});
}

export function engineMounts(o: EngineMountsOptions): { manager: MountManager; stop(): Promise<void> } {
  const others = () => {
    let self: string;
    try { self = o.registry.self().name; } catch { return []; }
    return o.registry.list().filter((c) => c.name !== self).map((c) => ({ name: c.name, online: c.state === "online" }));
  };
  const manager = new MountManager({
    os: o.os, live: o.live, support: o.support, others,
    ...(o.starter ? { starter: o.starter } : {}), ...(o.uid === undefined ? {} : { uid: o.uid }), ...(o.log ? { log: o.log } : {}),
  });
  let wasMain: boolean | undefined;
  const changed = () => {
    let main = false;
    try { main = o.registry.self().isMain; } catch { main = false; }
    const lost = wasMain === true && !main;
    wasMain = main;
    void (lost ? manager.endAll("this computer is no longer main") : manager.computersChanged())
      .catch((err: unknown) => o.log?.(`mount: following the computers failed: ${err instanceof Error ? err.message : String(err)}`));
  };
  try { wasMain = o.registry.self().isMain; } catch { wasMain = undefined; }
  const off = o.registry.watch(changed);
  return {
    manager,
    stop: async () => { off(); await manager.endAll("the engine stops"); },
  };
}
