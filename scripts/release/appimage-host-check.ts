// The AppImage's host (the host.ready identity check) on the real AppImage, started the way the unit starts it (`<AppImage> --moss-program=host`): the record names the
// .AppImage file, the engine knows it as the installed host, and the host process that comes up runs from the AppImage's own FUSE mount, which the engine ties back to that file.
// A stand-in is refused: the same program copied out of the AppImage, one that merely carries APPIMAGE in its environment, and an unrelated program.
// usage: bun scripts/release/appimage-host-check.ts <the .AppImage>
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostExecutables } from "../../packages/core/src/platform/login/host-exe";
import { hostImageCheck } from "../../packages/core/src/host/host-image";
import { MOUNT_MARK, peerImageFull, peerImageIdentity } from "../../packages/core/src/platform/image-identity";

const appimage = process.argv[2]!;
let failed = false;
const row = (ok: boolean, what: string, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail === "" ? "" : `: ${detail}`}`); if (!ok) failed = true; };

const home = mkdtempSync(join(tmpdir(), "ai-host-")); mkdirSync(join(home, "apps"));
writeFileSync(join(home, "apps", "code.json"), `${JSON.stringify({ record: 1, program: "code", bundlePath: appimage, release: "0.0.0", carries: { engine: true, host: true }, seenAt: 1 })}\n`);
const known = hostExecutables(home, "linux");
row(known.length === 1 && known[0]!.bin === appimage, "the installed host executable is the AppImage file", JSON.stringify(known));
const check = hostImageCheck({ home, os: "linux", dist: true, env: {} });

const kids: ReturnType<typeof spawn>[] = [];
const self = peerImageIdentity(process.pid, "linux");
const scratch = mkdtempSync(join(tmpdir(), "ai-peer-"));
const hostArgs = ["--moss-program=host", "--moss-headless", "--use-mock-keychain", "--no-sandbox"];
/** Starts `exe` with the host's arguments and reads its image id as the engine would, polled fast: the id is right from the exec on, for as long as the process lives (a host with no
 *  display may end a moment later). Returns the id once `until` says so, else the last one read. */
const peerOf = async (exe: string, until: (id: string) => boolean = () => true, env: Record<string, string> = {}): Promise<{ pid: number | null; id: string | null; name?: string }> => {
  const c = spawn(exe, hostArgs, { stdio: "ignore", env: { ...process.env, HOME: scratch, MOSS_HOME: join(scratch, "moss"), ...env } });
  kids.push(c);
  let id: string | null = null;
  let name: string | undefined;
  for (let i = 0; i < 600 && c.pid !== undefined; i++) {
    const { id: now, name: from } = await peerImageFull(c.pid, "linux");
    if (now !== null && now !== self) { id = now; name = from; if (until(now)) break; }
    if (c.exitCode !== null) break;
    await Bun.sleep(50);
  }
  return { pid: c.pid ?? null, id, name };
};

// The real launch.
const peer = await peerOf(appimage, (id) => id.includes(MOUNT_MARK));
if (peer.pid !== null) { try { for (const l of readFileSync(`/proc/${peer.pid}/mountinfo`, "utf8").split("\n")) if (l.includes(" - fuse.")) console.log("peer mount line:", l); } catch { console.log("(the host ended before its mountinfo was read)"); } }
row(peer.id !== null && peer.id.includes(MOUNT_MARK), "the host started from the AppImage has an image id that names the file its mount is made from", String(peer.id));
row(peer.id !== null && check(peer.id, peer.name).ok === true, "host.ready from that host is accepted", JSON.stringify(peer.id === null ? null : check(peer.id, peer.name)));

// Stand-ins. The program copied out of the AppImage (an extraction), run as a copy and as the extraction itself (what a system with no FUSE runs).
const ex = mkdtempSync(join(tmpdir(), "ai-extract-")); spawnSync(appimage, ["--appimage-extract"], { cwd: ex, stdio: "ignore" });
const xmain = join(ex, "squashfs-root", "moss-code");
const copy = join(scratch, "moss-code-copy"); copyFileSync(xmain, copy);
/** A refusal row must tell "no answer" from "refused": the peer's id is read again (up to 3 starts, each bounded by `peerOf`'s own 30 s) when a start gave none (a program that ended before its id could be read), and a row that still has none FAILS saying so. */
const verdictOf = async (exe: string, env: Record<string, string>): Promise<{ id: string | null; name?: string; tries: number }> => {
  for (let tries = 1; tries <= 3; tries++) { const r = await peerOf(exe, () => true, env); if (r.id !== null) return { id: r.id, name: r.name, tries }; }
  return { id: null, tries: 3 };
};
const cp = await verdictOf(copy, { APPIMAGE: appimage });
if (cp.id === null) row(false, "a copy of the program outside the mount, with APPIMAGE set, is refused", `no answer: its image id could not be read in ${cp.tries} starts of up to 30 s each (the process ended or never showed one), so there is no verdict to call a refusal`);
else row(!cp.id.includes(MOUNT_MARK) && check(cp.id, cp.name).ok === false, "a copy of the program outside the mount, with APPIMAGE set, is refused", JSON.stringify(cp.id) + (cp.tries > 1 ? ` (read at start ${cp.tries})` : ""));
const xp = await peerOf(xmain);
console.log("extracted run (no FUSE): peer image id", JSON.stringify(xp.id), "verdict", JSON.stringify(xp.id === null ? null : check(xp.id, xp.name)));
row(xp.id !== null && check(xp.id, xp.name).ok === false, "the extracted program is refused (nothing ties it to the file by identity)");
const sl = spawn("/bin/sleep", ["120"], { stdio: "ignore", env: { ...process.env, APPIMAGE: appimage } }); kids.push(sl);
const sp: { id: string | null; name?: string } = sl.pid === undefined ? { id: null } : await peerImageFull(sl.pid, "linux");
const sid = sp.id;
row(sid !== null && !sid.includes(MOUNT_MARK) && check(sid, sp.name).ok === false, "an unrelated program with APPIMAGE set is refused", JSON.stringify(sid));

for (const k of kids) { try { k.kill(); } catch { /* gone */ } }
process.exit(failed ? 1 : 0);
