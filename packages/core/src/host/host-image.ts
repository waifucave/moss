// Who may say `host.ready` on Windows and Linux: the installed host's own program. On macOS the `app` role's peer check names the signed
// program (platform/peer-signature.ts), so the host there is the signed MOSS Host helper. Windows and Linux sign no running image, and
// the token alone is any process of the user's: one that says hello as the host held `host.ready`, so the real host's own
// `host.ready` was turned away ("another host connection is still live") until its grace ran out.
//
// The check here is the one these systems can make: the PEER's executable FILE (by identity, `platform/image-identity.ts`, never by
// path) is the installed host's. Where the pid comes from:
//   Linux    the socket's peer credentials (SO_PEERCRED), read by the server (`MossConn.peerPid`); its file is `stat /proc/<pid>/exe`.
//   Windows  the pipe's client process, found by the server from its own pipe handles (`WindowsPipePeers`); its full image path is
//            `QueryFullProcessImageNameW` through `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` (`processIdentity`, win-pipe.ts), then
//            the file's id.
// The identity is read when the connection says hello and kept with it, so a pid reused afterwards names nothing here. Never a field the
// caller sends. The installed host is what the engine's own host start runs (`hostExecutables`, platform/login/host-exe.ts:
// MOSS Code's executable, or the one MOSS carries). It is a check against a stand-in program, not a seal: a process of the same user can
// still copy over or run the installed file's code under its own name; the floor and the lineage stand beside it, as for every app peer.
//
// A development build is as loose as macOS's dev profile: it also takes the program MOSS_HOST_COMMAND names (a checkout's host), and
// with no installed host known at all it takes any peer (nothing to compare with, said once in the log). A release build never does.
import type { DaemonPlatform } from "../platform/transport";
import { fileIdentity, peerImageIdentity } from "../platform/image-identity";
import { hostExecutables } from "../platform/login/host-exe";
import { parseHostCommand } from "./world";

export type HostImageVerdict = { ok: true; why?: string } | { ok: false; why: string };

export { peerImageIdentity };

export interface HostImageInput {
  readonly home: string;
  readonly os: DaemonPlatform;
  readonly dist: boolean;
  readonly env: Record<string, string | undefined>;
  /** Test seams. */
  readonly installed?: () => readonly string[];
  readonly identityOf?: (path: string) => string | null;
  readonly log?: (line: string) => void;
}

/** The door's check of a `host.ready`'s peer: `peerImageId` is the identity of the peer's program, read when its connection said hello
 *  (`MossConn.peerImageId`, from the pid the server read off the socket), kept with the connection, never read again here. It is compared
 *  with the identity of each installed host executable, which the engine stats itself. */
export function hostImageCheck(input: HostImageInput): (peerImageId: string | undefined) => HostImageVerdict {
  let saidNone = false;
  const identity = input.identityOf ?? fileIdentity;
  return (peerImageId) => {
    if (input.os !== "linux" && input.os !== "win32") return { ok: true }; // macOS: the signed program, named at the hello
    const installed = (input.installed ?? (() => hostExecutables(input.home, input.os).map((h) => h.bin)))();
    const command = input.dist ? undefined : parseHostCommand(input.env.MOSS_HOST_COMMAND)?.[0];
    const accepted = [...installed, ...(command === undefined ? [] : [command])];
    if (accepted.length === 0) {
      if (input.dist) return { ok: false, why: "no installed host is known to compare with" };
      if (!saidNone) { saidNone = true; input.log?.("[host] no installed host to compare a host.ready's program with (a development build): any peer is taken"); }
      return { ok: true };
    }
    if (peerImageId === undefined) return { ok: false, why: "the connection's program could not be identified" };
    if (accepted.some((a) => identity(a) === peerImageId)) return { ok: true };
    return { ok: false, why: "its program is not the installed host's file" };
  };
}
