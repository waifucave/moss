// Who may say `host.ready` on Windows and Linux: the installed host's own program. On macOS the `app` role's peer check names the signed
// program (platform/peer-signature.ts), so the host there is the signed MOSS Host helper. Windows and Linux sign no running image, and
// the token alone is any process of the user's: one that says hello as the host held `host.ready`, so the real host's own
// `host.ready` was turned away ("another host connection is still live") until its grace ran out.
//
// The check here is the one these systems can make: the PEER's executable FILE (by identity, `platform/image-identity.ts`, never by
// path) is the installed host's. Where the pid comes from:
//   Linux    the socket's peer credentials (SO_PEERCRED), read by the server (`MossConn.peerPid`); its file is `stat /proc/<pid>/exe`, and the
//            path it was started from is that link's own text: MOSS's window program and the host it carries are one file under two names in a
//            deb and an rpm, and only the host's name is the host.
//   Windows  the pipe's client process, found by the server from its own pipe handles (`WindowsPipePeers`); its full image path is
//            `QueryFullProcessImageNameW` through `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` (`processIdentity`, win-pipe.ts), then
//            the file's id.
// The identity is read when the connection says hello and kept with it, so a pid reused afterwards names nothing here. Never a field the
// caller sends. The installed host is what the engine's own host start runs (`hostExecutables`, platform/login/host-exe.ts:
// MOSS Code's executable, or the one MOSS carries). It is a check against a stand-in program, not a seal: a process of the same user can
// still copy over or run the installed file's code under its own name; the floor and the lineage stand beside it, as for every app peer.
//
// A development build is as loose as macOS's dev profile. MOSS_HOST_COMMAND is the developer's own word for what starts the host, and
// its first word is often not the host's image: the acceptance harness starts it through `/bin/sh` or a Bun client that hands a
// launcher the real argv, and the program that ends up running is a copy of the Electron binary. So with a command set, or with no
// installed host known at all, a development build takes any peer (said once in the log). A stand-in gains nothing there: the
// developer's own environment names the host, and the same user's process could start it as well. A release build never does: only
// the installed host's file, by identity, and MOSS_HOST_COMMAND is not read.
import { realpathSync } from "node:fs";
import type { DaemonPlatform } from "../platform/transport";
import { fileIdentity, foldWindowsPath, imageIdParts, longPathName, peerImageIdentity } from "../platform/image-identity";
import { hostExecutables, isAppImage } from "../platform/login/host-exe";
import { parseHostCommand } from "./world";

/** `other`: a DEFINITE different program (the connection's program is known, the installed hosts are known, none matches): the host that gets
 *  it leaves. `unknown`: the engine cannot tell (the program could not be read, or no installed host is known to compare with): nothing is
 *  said about the program; the engine tells the person and the host stays (a legitimate host must never be sent away by a record that failed
 *  to be written or a path the system spells oddly). */
export type HostImageVerdict = { ok: true; why?: string } | { ok: false; why: string; kind: "other" | "unknown" };

export { peerImageIdentity };

export interface HostImageInput {
  readonly home: string;
  readonly os: DaemonPlatform;
  readonly dist: boolean;
  readonly env: Record<string, string | undefined>;
  /** Test seams. */
  readonly installed?: () => readonly string[];
  readonly identityOf?: (path: string) => string | null;
  readonly longName?: (path: string) => string;
  readonly finalName?: (path: string) => string;
  readonly log?: (line: string) => void;
}

/** The door's check of a `host.ready`'s peer: `peerImageId` is the identity of the peer's program, read when its connection said hello
 *  (`MossConn.peerImageId`, from the pid the server read off the socket), kept with the connection, never read again here. It is compared
 *  with the identity of each installed host executable, which the engine stats itself. On Windows the NAME the peer was started under
 *  (`peerImageName`, 8.3 names expanded) must also be the installed host's path as recorded, case-folded: a stand-in has its own name, and a
 *  junction in the profile path (a moved profile folder, a redirected AppData) is the same spelling on both sides, so it passes. */
export function hostImageCheck(input: HostImageInput): (peerImageId: string | undefined, peerImageName?: string) => HostImageVerdict {
  let saidNone = false;
  const identity = input.identityOf ?? fileIdentity;
  const longName = input.longName ?? ((p: string) => longPathName(p) ?? p);
  // The program itself, or (an AppImage runs from a mount of its own file) the file its program is mounted from.
  const mounted = (a: string, id: string): boolean => { const w = identity(a); return w !== null && isAppImage(a) && w === imageIdParts(id).mountedFrom; };
  const matches = (a: string, id: string): boolean => { const w = identity(a); return w !== null && (w === imageIdParts(id).exe || mounted(a, id)); };
  return (peerImageId, peerImageName) => {
    if (input.os !== "linux" && input.os !== "win32") return { ok: true }; // macOS: the signed program, named at the hello
    const installed = (input.installed ?? (() => hostExecutables(input.home, input.os).map((h) => h.bin)))();
    const command = input.dist ? undefined : parseHostCommand(input.env.MOSS_HOST_COMMAND)?.[0];
    const accepted = [...installed, ...(command === undefined ? [] : [command])];
    if (input.dist && accepted.length === 0) return { ok: false, kind: "unknown", why: "no installed host is known to compare with" };
    if (!input.dist && (command !== undefined || accepted.length === 0)) {
      if (peerImageId !== undefined && accepted.some((a) => matches(a, peerImageId))) return { ok: true };
      if (!saidNone) { saidNone = true; input.log?.(command !== undefined ? "[host] MOSS_HOST_COMMAND names the host (a development build; its first word can be a launcher): any peer's host.ready is taken" : "[host] no installed host to compare a host.ready's program with (a development build): any peer is taken"); }
      return { ok: true };
    }
    if (peerImageId === undefined) return { ok: false, kind: "unknown", why: "the connection's program could not be identified" };
    if (input.os === "linux" && peerImageName === undefined) return { ok: false, kind: "unknown", why: "the path the connection's program was started from could not be read" };
    // The name the process was created under is the installed path in either spelling: as recorded (8.3 expanded), or its final path when
    // the recorded one runs through a junction or link (the system resolves the link when it starts the image). A stand-in's own name is
    // neither, and a name swapped for a link AFTER its start still reads as the stand-in's own.
    const sameName = (path: string): boolean => {
      if (input.os === "linux") {
        // An AppImage's program has a path in its mount, never the file's own: its mount named it (`matches`).
        if (mounted(path, peerImageId) || peerImageName === path) return true;
        try { return peerImageName === (input.finalName ?? ((p: string) => realpathSync.native(p)))(path); } catch { return false; }
      }
      if (peerImageName === undefined) return false;
      const have = foldWindowsPath(peerImageName);
      const named = longName(path);
      if (have === foldWindowsPath(named)) return true;
      try { return have === foldWindowsPath((input.finalName ?? ((p: string) => realpathSync.native(p)))(named)); } catch { return false; }
    };
    if (accepted.some((a) => matches(a, peerImageId) && (installed.includes(a) ? sameName(a) : true))) return { ok: true };
    return { ok: false, kind: "other", why: "its program is not the installed host's file" };
  };
}
