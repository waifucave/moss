// Who may say `host.ready` on Windows and Linux: the installed host's own program. On macOS the `app` role's peer check names the signed
// program (platform/peer-signature.ts), so the host there is the signed MOSS Host helper. Windows and Linux sign no running image, and
// the token alone is any process of the user's: one that says hello as the host held `host.ready`, so the real host's own
// `host.ready` was turned away ("another host connection is still live") until its grace ran out.
//
// The check here is the one these systems can make: the PEER's executable file is the installed host's. Where the pid comes from:
//   Linux    the socket's peer credentials (SO_PEERCRED), read by the server as the connection arrives (`MossConn.peerPid`); its
//            executable is `/proc/<pid>/exe` resolved.
//   Windows  the pipe's client process, found by the server from its own pipe handles (`WindowsPipePeers`); its full image path is
//            `QueryFullProcessImageNameW` through `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`, the same query the pipe-server check
//            makes (`processIdentity`, win-pipe.ts), allowed for a process of the same user.
// Never a field the caller sends. The installed host is what the engine's own host start runs (`hostExecutables`, platform/login/host-exe.ts:
// MOSS Code's executable, or the one MOSS carries). It is a check against a stand-in program, not a seal: a process of the same user can
// still copy over or run the installed file's code under its own name; the floor and the lineage stand beside it, as for every app peer.
//
// A development build is as loose as macOS's dev profile: it also takes the program MOSS_HOST_COMMAND names (a checkout's host), and
// with no installed host known at all it takes any peer (nothing to compare with, said once in the log). A release build never does.
import { readlinkSync, realpathSync } from "node:fs";
import type { DaemonPlatform } from "../platform/transport";
import { processIdentity } from "../platform/win-pipe";
import { hostExecutables } from "../platform/login/host-exe";
import { parseHostCommand } from "./world";

export type HostImageVerdict = { ok: true; why?: string } | { ok: false; why: string };

/** The executable file of a process of this user, or null (gone, or not ours to read). */
export function peerImage(pid: number, os: DaemonPlatform): string | null {
  try {
    if (os === "linux") return readlinkSync(`/proc/${pid}/exe`);
    if (os === "win32") return processIdentity(pid)?.image ?? null;
  } catch { /* gone */ }
  return null;
}

/** An image path in one form: real where it can be (a link to the program is the program), and folded where the file system folds. A running program
 *  whose file was replaced since (an update) reads `<path> (deleted)` on Linux: the path it ran from. */
export function imageForm(path: string, os: DaemonPlatform): string {
  let p = os === "linux" ? path.replace(/ \(deleted\)$/, "") : path;
  try { p = realpathSync.native(p); } catch { /* not on disk: the path as given */ }
  return os === "win32" ? p.replace(/\//g, "\\").toLowerCase() : p;
}

export interface HostImageInput {
  readonly home: string;
  readonly os: DaemonPlatform;
  readonly dist: boolean;
  readonly env: Record<string, string | undefined>;
  /** Test seams. */
  readonly imageOf?: (pid: number) => string | null;
  readonly installed?: () => readonly string[];
  readonly log?: (line: string) => void;
}

/** The door's check of a `host.ready`'s peer, by the pid the server read from the socket. */
export function hostImageCheck(input: HostImageInput): (pid: number | undefined) => HostImageVerdict {
  let saidNone = false;
  return (pid) => {
    if (input.os !== "linux" && input.os !== "win32") return { ok: true }; // macOS: the signed program, named at the hello
    const installed = (input.installed ?? (() => hostExecutables(input.home, input.os).map((h) => h.bin)))();
    const command = input.dist ? undefined : parseHostCommand(input.env.MOSS_HOST_COMMAND)?.[0];
    const accepted = [...installed, ...(command === undefined ? [] : [command])];
    if (accepted.length === 0) {
      if (input.dist) return { ok: false, why: "no installed host is known to compare with" };
      if (!saidNone) { saidNone = true; input.log?.("[host] no installed host to compare a host.ready's program with (a development build): any peer is taken"); }
      return { ok: true };
    }
    if (pid === undefined || pid <= 0) return { ok: false, why: "the connection's process is unknown" };
    const image = (input.imageOf ?? ((p) => peerImage(p, input.os)))(pid);
    if (image === null) return { ok: false, why: "the connection's program can't be read" };
    const mine = imageForm(image, input.os);
    if (accepted.some((a) => imageForm(a, input.os) === mine)) return { ok: true };
    return { ok: false, why: `its program (${image}) is not the installed host's` };
  };
}
