// The engine's mounts wired to the computer registry (src/mount/engine-mounts.ts, lane XC's engine slice 2): a change
// of the computers reaches the manager; this computer no longer main ends every mount; what each OS can have now.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerView } from "@waifucave/moss-protocol";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { LiveMounts } from "../../src/fence/live-mounts";
import { BWRAP_PATHS_KEEP_MS, BWRAP_PATHS_TIMEOUT_MS, BWRAP_PATHS_UNDECIDED_MS, bwrapPathsCache, pathIdentity, deniesOutlivedEverything, deniesSinceFile, engineMounts, launcherBwrapPaths, mountProfileDeniesInPlace, OLDER_MOSS_RUNNING, olderInstallHomes, olderMossRunning, otherHomesDenyThis, ownRecordThere, realLauncherPairDeps, RESTART_LINE, launcherPlace, NO_PACKAGE_LINE, PACKAGE_LAUNCHERS, linuxLauncherPair, mountSwitchOn, rootOwnedAlone, setMountSwitchForTest, supportHere, thisComputerMountSupport, type LauncherPairDeps, type OutlivedDeps } from "../../src/mount/engine-mounts";
import { renamedFromHomes } from "../../src/other-installs";
import { createServer } from "node:net";
import type { MountHandle } from "../../src/mount/manager";
import { hostOs } from "../../src/tree/names";
import { darwinTest } from "../helpers/darwin-only";
import { volumeOf } from "../../src/mount/macos-mounts";
import { resolveEndpoint } from "../../src/platform/transport";
import { setOtherMossHomes, TOO_MANY_HOMES_LINE } from "../../src/fence/mount-homes";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const view = (name: string, o: Partial<ComputerView> = {}) => ({ name, state: "online", isMain: false, ...o }) as unknown as ComputerView;

/** The record of the denies, made at an earlier boot than this one. */
const restartedSince: OutlivedDeps = { bootId: () => "BOOT-2", read: () => `${JSON.stringify({ since: "BOOT-1", fresh: false })}\n`, write: () => {} };

/** A marker store and a boot id the row moves. */
function markers() {
  const files = new Map<string, string>();
  const s = { boot: "BOOT-1" as string | undefined, writable: true };
  const d: OutlivedDeps = { bootId: () => s.boot, read: (p) => files.get(p), write: (p, t) => { if (!s.writable) throw new Error("read-only"); files.set(p, t); } };
  return { files, s, d };
}

describe("the engine's mounts", () => {
  test("what each OS can have now: none until its way lands; Linux with the launcher, macOS with its helper", () => {
    expect("none" in thisComputerMountSupport("linux")).toBe(true);
    expect("none" in thisComputerMountSupport("macos")).toBe(true);
    expect("none" in thisComputerMountSupport("windows")).toBe(true);
    expect(supportHere("linux", { linuxLauncher: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" } })).toEqual({ scope: "command" });
    expect(supportHere("macos", { macosHelper: "/Applications/MOSS.app/Contents/Helpers/moss-mount" })).toEqual({ scope: "session" });
  });

  test("THE SWITCH: on in production for Linux, off for macOS; off, nothing is had whatever the pair; on, Linux has live folders only with the pair", () => {
    const pair = () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" });
    expect(mountSwitchOn("linux")).toBe(true);
    expect(mountSwitchOn("macos")).toBe(false);
    expect(mountSwitchOn("windows")).toBe(false);
    setMountSwitchForTest({ linux: false });
    expect(thisComputerMountSupport("linux", { linux: pair })).toEqual({ none: "live folders are off on this computer for now" });
    setMountSwitchForTest({ linux: true });
    try {
      expect(thisComputerMountSupport("linux", { linux: pair })).toEqual({ scope: "command" });
      expect(thisComputerMountSupport("linux", { linux: () => ({ why: "bubblewrap isn't installed" }) })).toEqual({ none: "bubblewrap isn't installed" });
      expect("none" in thisComputerMountSupport("linux")).toBe(true);
      expect("none" in thisComputerMountSupport("macos")).toBe(true);
    } finally { setMountSwitchForTest(undefined); }
    expect(mountSwitchOn("linux")).toBe(true);
  });

  test("where the launcher is looked for: beside the engine when root's alone, else where the deb or rpm installs it (the app's engine runs from its copy under the home)", () => {
    const home = "/home/p/.moss/bin/daemon/moss-core";
    const at = (there: string[], root: string[] = there) => launcherPlace(home, { exists: (p) => there.includes(p), rootOwned: (p) => root.includes(p) });
    expect(PACKAGE_LAUNCHERS).toEqual(["/opt/moss-code/resources/daemon/moss-mount", "/opt/moss/resources/daemon/moss-mount"]);
    expect(at([])).toBe("/home/p/.moss/bin/daemon/moss-mount");
    expect(at(["/opt/moss-code/resources/daemon/moss-mount"])).toBe("/opt/moss-code/resources/daemon/moss-mount");
    expect(at(["/opt/moss/resources/daemon/moss-mount"])).toBe("/opt/moss/resources/daemon/moss-mount");
    // A copy beside the home's engine that isn't root's is passed over for the package's own.
    expect(at(["/home/p/.moss/bin/daemon/moss-mount", "/opt/moss/resources/daemon/moss-mount"], ["/opt/moss/resources/daemon/moss-mount"])).toBe("/opt/moss/resources/daemon/moss-mount");
    // An engine run from the package's own folder takes the one beside it.
    expect(launcherPlace("/opt/moss/resources/daemon/moss-core", { exists: () => true, rootOwned: () => true })).toBe("/opt/moss/resources/daemon/moss-mount");
  });

  test("no launcher a package put in place: the person told once, only with another computer paired", () => {
    setMountSwitchForTest({ linux: true });
    const run = (list: ComputerView[]) => {
      const told: string[] = [];
      let watcher: () => void = () => {};
      const registry = { list: () => list, self: () => view("Alpha", { isMain: true }), watch: (fn: () => void) => { watcher = fn; return () => {}; } };
      engineMounts({ os: "linux", mossHome: "/moss-unused", registry, live: new LiveMounts(), support: () => ({ none: "x" }), noPackage: () => true, tellPerson: (l) => told.push(l) });
      return { told, again: () => watcher() };
    };
    expect(run([view("Alpha", { isMain: true })]).told).toEqual([]);
    const two = run([view("Alpha", { isMain: true }), view("Studio")]);
    two.again();
    expect(two.told).toEqual([NO_PACKAGE_LINE]);
    setMountSwitchForTest(undefined);
  });

  test("Linux's launcher pair: installed, root-owned, bubblewrap there, and the bubblewrap the runtime uses is one the launcher runs", () => {
    const deps = (o: { exists?: string[]; root?: boolean; accepted?: string[] | undefined }): LauncherPairDeps => ({
      mossMount: "/opt/moss/resources/daemon/moss-mount",
      exists: (p) => (o.exists ?? ["/opt/moss/resources/daemon/moss-mount", "/usr/bin/bwrap"]).includes(p),
      rootOwned: () => o.root ?? true,
      accepted: () => ("accepted" in o ? o.accepted : ["/usr/bin/bwrap"]),
    });
    expect(linuxLauncherPair(deps({}))).toEqual({ mossMount: "/opt/moss/resources/daemon/moss-mount", bwrap: "/usr/bin/bwrap" });
    expect(linuxLauncherPair(deps({ exists: ["/usr/bin/bwrap"] }))).toEqual({ why: "no mount launcher is installed (MOSS's deb or rpm installs one)", noPackage: true });
    expect("why" in linuxLauncherPair(deps({ root: false }))).toBe(true);
    expect(linuxLauncherPair(deps({ exists: ["/opt/moss/resources/daemon/moss-mount"] }))).toEqual({ why: "bubblewrap isn't installed" });
    expect("why" in linuxLauncherPair(deps({ accepted: undefined }))).toBe(true);
    expect(linuxLauncherPair(deps({ exists: ["/opt/moss/resources/daemon/moss-mount", "/usr/local/bin/bwrap"] }))).toEqual({ why: "the mount launcher doesn't run the bubblewrap the agent runtime uses (/usr/local/bin/bwrap)" });
    // The launcher said nothing passes (exit 0, no line): no live folder.
    expect(linuxLauncherPair(deps({ accepted: [] }))).toEqual({ why: "the mount launcher doesn't run the bubblewrap the agent runtime uses (/usr/bin/bwrap)" });
    // The launcher is asked only once it is root's alone.
    let asked = 0;
    linuxLauncherPair({ ...deps({ root: false }), accepted: () => { asked++; return ["/usr/bin/bwrap"]; } });
    expect(asked).toBe(0);
  });

  test("the bubblewrap is the one the agent runtime's own launcher picks (its launcherBwrapPath), for every set of paths there", () => {
    // The runtime's list, in its order, read through its own public function (agent runtime 0.0.99's `./sandbox`): the
    // FIXED list lane FS's `moss-mount --bwrap-paths` checks. A runtime pin that changes it fails here first.
    const seen: string[] = [];
    expect(launcherBwrapPath((p) => { seen.push(p); return false; })).toBeUndefined();
    expect(seen).toEqual(["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]);
    const mossMount = "/opt/moss/resources/daemon/moss-mount";
    for (let mask = 1; mask < 8; mask++) {
      const there = seen.filter((_, i) => (mask >> i) & 1);
      const exists = (p: string) => p === mossMount || there.includes(p);
      const pair = linuxLauncherPair({ mossMount, exists, rootOwned: () => true, accepted: () => seen });
      expect(pair).toEqual({ mossMount, bwrap: launcherBwrapPath(exists)! });
      expect(pair).toEqual({ mossMount, bwrap: there[0]! });
    }
  });

  describe("moss-mount --bwrap-paths, read by the engine (lane FS's contract), with a stand-in launcher", () => {
    const standIn = (body: string): string => {
      const d = realpathSync(mkdtempSync(join(tmpdir(), "bwrap-paths-")));
      dirs.push(d);
      const f = join(d, "moss-mount");
      writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      chmodSync(f, 0o755);
      return f;
    };
    const read = (f: string, o: { timeoutMs?: number } = {}) => {
      const log: string[] = [];
      return { paths: launcherBwrapPaths(f, { log: (l) => log.push(l), ...o }), log };
    };

    test("exit 0 with one absolute path per line: those paths, in order, and nothing logged", () => {
      const r = read(standIn(`[ "$1" = --bwrap-paths ] || exit 9\nprintf '/usr/bin/bwrap\\n/bin/bwrap\\n'`));
      expect(r.paths).toEqual(["/usr/bin/bwrap", "/bin/bwrap"]);
      expect(r.log).toEqual([]);
    });

    test("exit 0 and nothing printed: none passes (an empty list, no live folder, nothing logged)", () => {
      const r = read(standIn("exit 0"));
      expect(r.paths).toEqual([]);
      expect(r.log).toEqual([]);
    });

    test("exit 2 with nothing printed: it couldn't decide, so undefined and one log line", () => {
      const r = read(standIn("exit 2"));
      expect(r.paths).toBeUndefined();
      expect(r.log).toHaveLength(1);
      expect(r.log[0]).toContain("couldn't decide");
    });

    test("any other exit, even with good lines printed: undefined", () => {
      expect(read(standIn("echo /usr/bin/bwrap; exit 1")).paths).toBeUndefined();
      expect(read(standIn("echo /usr/bin/bwrap; exit 125")).paths).toBeUndefined();
      expect(read(standIn("kill -9 $$")).paths).toBeUndefined();
    });

    test("output that isn't plain absolute paths: undefined", () => {
      for (const out of ["usr/bin/bwrap", "/usr/bin/bwrap\\n\\n/bin/bwrap", "/usr/bin/../bin/bwrap", "/usr/bin/bwrap/", "/usr/bin/bwrap\\r", " /usr/bin/bwrap"]) {
        expect(read(standIn(`printf '${out}\\n'`)).paths).toBeUndefined();
      }
      // Far more than any answer (64 KiB): not read whole, undefined.
      expect(read(standIn("i=0; while [ $i -lt 4096 ]; do echo /usr/bin/bwrap-long-name-padding; i=$((i+1)); done")).paths).toBeUndefined();
    });

    test("no answer within the timeout: undefined (the launcher killed), said in the log", () => {
      const t0 = Date.now();
      const r = read(standIn("exec sleep 5"), { timeoutMs: 300 });
      expect(r.paths).toBeUndefined();
      expect(Date.now() - t0).toBeLessThan(3000);
      expect(r.log.join("\n")).toContain("no answer within 300 ms");
      expect(BWRAP_PATHS_TIMEOUT_MS).toBe(2000);
    });

    test("the same problem at every check is logged once; a new one is logged again", () => {
      const two = standIn("exit 2");
      const log: string[] = [];
      for (let i = 0; i < 3; i++) launcherBwrapPaths(two, { log: (l) => log.push(l) });
      expect(log).toHaveLength(1);
      launcherBwrapPaths(standIn("exit 7"), { log: (l) => log.push(l) });
      expect(log).toHaveLength(2);
      expect(log[1]).toContain("exit 7");
    });

    test("the engine's own environment never reaches it", () => {
      process.env.PROBE_SECRET = "dummy123";
      try {
        const r = read(standIn(`if [ -n "$PROBE_SECRET" ]; then exit 2; fi; echo /usr/bin/bwrap`));
        expect(r.paths).toEqual(["/usr/bin/bwrap"]);
      } finally { delete process.env.PROBE_SECRET; }
    });
  });

  test("root's alone: the file and every folder above it, by name and by real path, root-owned and writable by no one else", () => {
    const st = (owners: Record<string, { uid: number; mode: number; file?: boolean }>) => (p: string) => {
      const o = owners[p];
      if (o === undefined) throw new Error(`ENOENT ${p}`);
      return { uid: o.uid, mode: o.mode, isFile: () => o.file === true };
    };
    const root = { uid: 0, mode: 0o40755 };
    const tree = { "/": root, "/opt": root, "/opt/moss": root, "/opt/moss/moss-mount": { uid: 0, mode: 0o100755, file: true } };
    const same = (p: string) => p;
    expect(rootOwnedAlone("/opt/moss/moss-mount", st(tree), same)).toBe(true);
    expect(rootOwnedAlone("opt/moss/moss-mount", st(tree), same)).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st({ ...tree, "/opt/moss/moss-mount": { uid: 1000, mode: 0o100755, file: true } }), same)).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st({ ...tree, "/opt/moss/moss-mount": { uid: 0, mode: 0o100775, file: true } }), same)).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st({ ...tree, "/opt/moss": { uid: 0, mode: 0o40777 } }), same)).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st({ ...tree, "/opt": { uid: 1000, mode: 0o40755 } }), same)).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st({ ...tree, "/opt/moss/moss-mount": { uid: 0, mode: 0o40755 } }), same)).toBe(false);
    // A link: its real path's folders count too (a user's folder on the way is no).
    const linked = { ...tree, "/home": root, "/home/u": { uid: 1000, mode: 0o40755 }, "/home/u/moss-mount": { uid: 0, mode: 0o100755, file: true } };
    expect(rootOwnedAlone("/opt/moss/moss-mount", st(linked), () => "/home/u/moss-mount")).toBe(false);
    expect(rootOwnedAlone("/opt/moss/moss-mount", st(tree), () => { throw new Error("ENOENT"); })).toBe(false);
    // The temp folder (sticky, world-writable) is never root's alone, so a stand-in there is never run by the engine.
    const d = realpathSync(mkdtempSync(join(tmpdir(), "root-alone-")));
    dirs.push(d);
    writeFileSync(join(d, "moss-mount"), "#!/bin/sh\n", { mode: 0o755 });
    expect(rootOwnedAlone(join(d, "moss-mount"))).toBe(false);
  });

  test("the real deps look for moss-mount beside the engine's own executable", () => {
    expect(realLauncherPairDeps({ execPath: "/opt/MOSS/resources/daemon/moss-core" }).mossMount).toBe("/opt/MOSS/resources/daemon/moss-mount");
  });

  describe("--bwrap-paths asked once per window (the cache only decides whether the outer stage is offered)", () => {
    const clocked = (answers: (readonly string[] | undefined)[]) => {
      const c = { t: 1_000_000, asks: 0, ids: new Map<string, string>() };
      const cache = bwrapPathsCache({
        ask: () => answers[Math.min(c.asks++, answers.length - 1)],
        identity: (p) => c.ids.get(p) ?? "-",
        candidates: () => ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"],
        now: () => c.t,
      });
      return { c, cache };
    };

    test("an unchanged key within the window spawns nothing; a yes (or an empty list) lives at most 60 s", () => {
      const { c, cache } = clocked([["/usr/bin/bwrap"], []]);
      c.ids.set("/m", "1:2:3:4");
      for (let i = 0; i < 5; i++) expect(cache("/m")).toEqual(["/usr/bin/bwrap"]);
      expect(c.asks).toBe(1);
      c.t += BWRAP_PATHS_KEEP_MS - 1;
      expect(cache("/m")).toEqual(["/usr/bin/bwrap"]);
      expect(c.asks).toBe(1);
      c.t += 1; // 60 s, the key unchanged: asked again
      expect(cache("/m")).toEqual([]);
      expect(c.asks).toBe(2);
      c.t += BWRAP_PATHS_KEEP_MS - 1; // the empty list is kept the same way
      expect(cache("/m")).toEqual([]);
      expect(c.asks).toBe(2);
      expect(BWRAP_PATHS_KEEP_MS).toBe(60_000);
    });

    test("a changed change time of the launcher, or of any candidate (one that appears included), asks again at once", () => {
      const { c, cache } = clocked([["/usr/bin/bwrap"]]);
      c.ids.set("/m", "1:2:3:4");
      cache("/m");
      c.ids.set("/m", "1:2:9:4");
      cache("/m");
      expect(c.asks).toBe(2);
      c.ids.set("/usr/local/bin/bwrap", "1:7:7:7"); // a candidate that wasn't there is now
      cache("/m");
      expect(c.asks).toBe(3);
      cache("/m");
      expect(c.asks).toBe(3);
    });

    test("could not decide is kept 30 s, never longer, and logged once", () => {
      const log: string[] = [];
      const d = realpathSync(mkdtempSync(join(tmpdir(), "bwrap-cache-")));
      dirs.push(d);
      const f = join(d, "moss-mount");
      writeFileSync(f, "#!/bin/sh\nexit 2\n", { mode: 0o755 });
      let t = 5_000_000, asks = 0;
      const cache = bwrapPathsCache({ ask: (m) => { asks++; return launcherBwrapPaths(m, { log: (l) => log.push(l) }); }, now: () => t });
      for (let i = 0; i < 4; i++) expect(cache(f)).toBeUndefined();
      expect(asks).toBe(1);
      t += BWRAP_PATHS_UNDECIDED_MS - 1;
      cache(f);
      expect(asks).toBe(1);
      t += 1;
      cache(f);
      expect(asks).toBe(2);
      expect(log.filter((l) => l.includes(f))).toHaveLength(1);
      expect(BWRAP_PATHS_UNDECIDED_MS).toBe(30_000);
    });

    test("a caller with no log never swallows the line: the next caller with one still says it", () => {
      const d = realpathSync(mkdtempSync(join(tmpdir(), "bwrap-nolog-")));
      dirs.push(d);
      const f = join(d, "moss-mount");
      writeFileSync(f, "#!/bin/sh\nexit 2\n", { mode: 0o755 });
      expect(launcherBwrapPaths(f)).toBeUndefined();
      const log: string[] = [];
      expect(launcherBwrapPaths(f, { log: (l) => log.push(l) })).toBeUndefined();
      expect(log).toHaveLength(1);
      // Through the cache too: the log is the asking caller's.
      const cache = bwrapPathsCache();
      const later: string[] = [];
      writeFileSync(f, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
      cache(f, (l) => later.push(l));
      expect(later.join("\n")).toContain("exit 3");
    });

    test("a hung launcher costs one wait per window, not one per command", () => {
      const d = realpathSync(mkdtempSync(join(tmpdir(), "bwrap-hung-")));
      dirs.push(d);
      const f = join(d, "moss-mount");
      writeFileSync(f, "#!/bin/sh\nexec sleep 5\n", { mode: 0o755 });
      let asks = 0;
      const cache = bwrapPathsCache({ ask: (m) => { asks++; return launcherBwrapPaths(m, { timeoutMs: 300 }); } });
      const t0 = Date.now();
      for (let i = 0; i < 5; i++) expect(cache(f)).toBeUndefined();
      expect(asks).toBe(1);
      expect(Date.now() - t0).toBeLessThan(2_000);
    });

    test("the real key: the launcher's own identity changes when it is replaced or touched", () => {
      const d = realpathSync(mkdtempSync(join(tmpdir(), "bwrap-id-")));
      dirs.push(d);
      const f = join(d, "moss-mount");
      writeFileSync(f, "#!/bin/sh\necho /usr/bin/bwrap\n", { mode: 0o755 });
      const a = pathIdentity(f);
      chmodSync(f, 0o700); // a change time
      expect(pathIdentity(f)).not.toBe(a);
      expect(pathIdentity(join(d, "none"))).toBe("->-");
    });
  });

  test("the profile half of the hard guard is drawn from the settings every caller starts from", () => {
    if (process.platform === "win32") { expect(mountProfileDeniesInPlace("C:\\m", "windows")).not.toBe(true); return; }
    const home = realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-")));
    dirs.push(home);
    expect(mountProfileDeniesInPlace(home, hostOs())).toBe(true);
    // A `*` or `?` can't be spelt exactly: fail closed, with the reason.
    expect(mountProfileDeniesInPlace(join(home, "a*b"), hostOs())).toContain("can't spell exactly");
    // A `[`: MOSS's own profile spells it (a real-Seatbelt row), the agent runtime's renderers aren't run yet: refused.
    expect(mountProfileDeniesInPlace(join(home, "a[b]"), hostOs())).toContain("isn't yet proven to spell exactly");
  });

  test("an upgraded home waits for a restart, told by the BOOT ID (a clock set forward is no restart); after a new boot id, it mounts", () => {
    const { files, s, d } = markers();
    const wait = deniesOutlivedEverything("/m", "macos", { fresh: false }, d);
    expect(wait).toEqual({ why: expect.stringContaining("comes after this Mac restarts once"), person: RESTART_LINE });
    expect(RESTART_LINE).toBe("Folders from your other computers will appear after this Mac restarts once.");
    expect(JSON.parse(files.get(deniesSinceFile("/m"))!)).toEqual({ since: "BOOT-1", fresh: false });
    // Another start in the same boot (whatever the clock says): still waits; the marker as it was.
    expect(deniesOutlivedEverything("/m", "macos", { fresh: false }, d)).not.toBe(true);
    expect(JSON.parse(files.get(deniesSinceFile("/m"))!)).toEqual({ since: "BOOT-1", fresh: false });
    // A new boot id: every process running began under the denies.
    s.boot = "BOOT-2";
    expect(deniesOutlivedEverything("/m", "macos", { fresh: false }, d)).toBe(true);
    expect(deniesSinceFile("/m")).toBe("/m/run/mount-homes-since");
  });

  test("a fresh home mounts at once, in this start and every later one; an erased and recreated home in the same boot isn't fresh and waits", () => {
    const { files, d } = markers();
    expect(deniesOutlivedEverything("/f", "macos", { fresh: true }, d)).toBe(true);
    expect(JSON.parse(files.get(deniesSinceFile("/f"))!)).toEqual({ since: "BOOT-1", fresh: true });
    expect(deniesOutlivedEverything("/f", "macos", { fresh: false }, d)).toBe(true); // a later start, same boot
    // Erased (its run/ and marker gone) and made again in the same boot: the daemon passes fresh false (an engine ran on
    // its path since boot, EngineRecords), so it waits.
    files.delete(deniesSinceFile("/f"));
    expect(deniesOutlivedEverything("/f", "macos", { fresh: false }, d)).toEqual({ why: expect.any(String), person: RESTART_LINE });
  });

  test("a marker holding garbage: refused (fails closed), written again as not fresh, the person told the restart line; unwritable: told MOSS can't record it", () => {
    const { files, s, d } = markers();
    for (const junk of ["garbage", "{}", JSON.stringify({ since: 5, fresh: true }), JSON.stringify({ since: "BOOT-0" })]) {
      files.set(deniesSinceFile("/g"), junk);
      // Garbage is never fresh, even when this start says it is.
      expect(deniesOutlivedEverything("/g", "macos", { fresh: true }, d)).toEqual({ why: expect.any(String), person: RESTART_LINE });
      expect(JSON.parse(files.get(deniesSinceFile("/g"))!)).toEqual({ since: "BOOT-1", fresh: false });
    }
    files.set(deniesSinceFile("/g"), "garbage");
    s.writable = false;
    const stuck = deniesOutlivedEverything("/g", "macos", { fresh: false }, d);
    expect(stuck).not.toBe(true);
    expect((stuck as { person: string }).person).toBe("Folders from your other computers can't appear on this Mac until MOSS can write /g/run/mount-homes-since.");
    // No boot id: never "since a restart".
    s.boot = undefined;
    expect((deniesOutlivedEverything("/g", "macos", { fresh: true }, d) as { person: string }).person).toContain("can't read when it last started");
    // Linux (bubblewrap ends a command with the engine) and Windows: nothing to wait for here.
    expect(deniesOutlivedEverything("/g", "linux", { fresh: false }, d)).toBe(true);
    expect(deniesOutlivedEverything("/g", "windows", { fresh: false }, d)).toBe(true);
  });

  test("another MOSS home's engine since boot must deny this home's live folders; unreadable records say no", () => {
    const rec = (home: string, denies: string[]) => ({ home, boot: "BOOT-1", denies });
    expect(otherHomesDenyThis("/u/.moss", { thisBoot: () => [] })).toBe(true);
    expect(otherHomesDenyThis("/u/.moss", { thisBoot: () => [rec("/u/.moss", ["/u/.moss"])] })).toBe(true);
    expect(otherHomesDenyThis("/u/.moss", { thisBoot: () => [rec("/u/.moss-dev", ["/u/.moss-dev", "/u/.moss"])] })).toBe(true);
    expect(otherHomesDenyThis("/u/.moss", { thisBoot: () => [rec("/u/custom", ["/u/custom"])] })).toContain("another MOSS install on this account (/u/custom)");
    expect(otherHomesDenyThis("/u/.moss", { thisBoot: () => undefined })).toContain("can't be read");
  });

  test("an older MOSS RUNNING at another home (a live socket, no record this boot) refuses; with a record that denies this home, or only on disk, it doesn't", async () => {
    if (process.platform === "win32") return;
    // Temp homes only, short paths (a Unix socket's path holds about 100 bytes); never the person's real ~/.moss.
    const root = mkdtempSync(join(tmpdir(), "em-"));
    dirs.push(root);
    const ours = join(root, "a"), other = join(root, "b");
    mkdirSync(join(other, "run"), { recursive: true });
    mkdirSync(ours, { recursive: true });
    const none = { thisBoot: () => [{ home: ours, boot: "B", denies: [ours] }], everyHome: () => [] };
    // Only on disk, nothing listening: never blocks.
    expect(await olderMossRunning(ours, none, [other])).toBe(true);
    // A stand-in engine listening at the other home's socket, no record of that home this boot: refused, with the line.
    const server = createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(join(other, "run", "core.sock"), r));
    const seen: string[] = [];
    server.on("connection", () => seen.push("connected"));
    try {
      expect(await olderMossRunning(ours, none, [other])).toBe(`${OLDER_MOSS_RUNNING} (it answers at ${join(other, "run", "core.sock")})`);
      expect(OLDER_MOSS_RUNNING).toBe("another MOSS on this computer is an older version; folders from other computers appear once it is updated or closed");
      // A home a record names from an earlier boot is looked at too.
      expect(await olderMossRunning(ours, { thisBoot: none.thisBoot, everyHome: () => [other] }, [])).toBe(`${OLDER_MOSS_RUNNING} (it answers at ${join(other, "run", "core.sock")})`);
      // The same engine with a record this boot (one that denies this home): it is no older MOSS (otherHomesDenyThis
      // judges its denies).
      const recorded = { thisBoot: () => [...none.thisBoot(), { home: other, boot: "B", denies: [other, ours] }], everyHome: () => [] };
      expect(await olderMossRunning(ours, recorded, [other])).toBe(true);
      expect(otherHomesDenyThis(ours, recorded)).toBe(true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    // Connect only: nothing was sent (the stand-in saw connections and no data).
    expect(seen.length).toBeGreaterThan(0);
  });

  // macOS only: the guard reads the profile this computer draws (a Linux runner draws no macOS read denies, so the
  // guard refuses there on the profile before it looks for an older MOSS); session mounts are macOS's form.
  darwinTest("the guard with an older MOSS running: no live folder, the reason in the bot's unavailable line; once it closes, the next command mounts", async () => {
    const root = mkdtempSync(join(tmpdir(), "em-"));
    dirs.push(root);
    const ours = realpathSync(root), other = join(root, "b");
    const scratch = join(ours, "scratch");
    mkdirSync(scratch, { recursive: true });
    mkdirSync(join(other, "run"), { recursive: true });
    const server = createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(join(other, "run", "core.sock"), r));
    const registry = { list: () => [view("Alpha", { isMain: true }), view("Studio")], self: () => view("Alpha", { isMain: true }), watch: () => () => {} };
    const { manager } = engineMounts({
      os: "macos", mossHome: ours, registry, live: new LiveMounts(), support: () => ({ scope: "session" }),
      verify: () => true, outlived: restartedSince, otherHomes: () => [other],
      records: { thisBoot: () => [{ home: ours, boot: "BOOT-2", denies: [ours] }], everyHome: () => [] },
      starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async () => {} }) satisfies MountHandle },
    });
    manager.attach("s1", scratch);
    try {
      expect(await manager.prepare("s1")).toEqual([]);
      expect(manager.notes("s1")[0]).toContain(OLDER_MOSS_RUNNING);
    } finally { await new Promise<void>((r) => server.close(() => r())); }
    // No registry change needed: a computer the guard alone kept out is tried again at the next command.
    expect((await manager.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
  });

  test("the engine's own record missing (never written, or the folder renamed away): no session mount", () => {
    expect(ownRecordThere("/u/.moss", { thisBoot: () => [] })).toContain("record of its own start");
    expect(ownRecordThere("/u/.moss", { thisBoot: () => undefined })).not.toBe(true);
    expect(ownRecordThere("/u/.moss", { thisBoot: () => [{ home: "/u/.moss", boot: "B", denies: [] }] })).toBe(true);
  });

  // macOS only: the restart wait is macOS's (Linux's commands die with the engine), and the profile the guard reads is
  // the one this computer draws (a Linux runner draws no macOS read denies, so the guard refuses there before the wait).
  darwinTest("the guard at work: the person told once while a live folder waits; mounts once the boot changed", async () => {
    const scratch = join(realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-"))), "scratch");
    dirs.push(join(scratch, ".."));
    mkdirSync(scratch);
    const registry = { list: () => [view("Alpha", { isMain: true }), view("Studio")], self: () => view("Alpha", { isMain: true }), watch: () => () => {} };
    const told: string[] = [];
    const { d } = markers();
    const { manager } = engineMounts({
      os: "macos", mossHome: join(scratch, ".."), registry, live: new LiveMounts(), support: () => ({ scope: "session" }),
      verify: () => true, outlived: d, records: { thisBoot: () => [], everyHome: () => [] }, otherHomes: () => [], tellPerson: (l) => told.push(l),
      starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async () => {} }) satisfies MountHandle },
    });
    manager.attach("s1", scratch);
    expect(await manager.prepare("s1")).toEqual([]);
    expect(manager.canMount()).toBe(false);
    expect(told).toEqual([RESTART_LINE]);
    expect(manager.notes("s1")[0]).toContain("comes after this Mac restarts once");
  });

  darwinTest("a MOSS home on a volume that reuses file numbers and has no owner (exFAT, FAT) gets no session mount; APFS and Mac OS Extended do; the real home's volume is read", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-")));
    dirs.push(root);
    const scratch = join(root, "scratch");
    mkdirSync(scratch);
    const registry = { list: () => [view("Alpha", { isMain: true }), view("Studio")], self: () => view("Alpha", { isMain: true }), watch: () => () => {} };
    const run = async (volume: string | undefined) => {
      const { manager } = engineMounts({
        os: "macos", mossHome: root, registry, live: new LiveMounts(), support: () => ({ scope: "session" }), homeVolume: () => volume,
        verify: () => true, outlived: restartedSince, otherHomes: () => [], probe: async () => false,
        records: { thisBoot: () => [{ home: root, boot: "BOOT-2", denies: [root] }], everyHome: () => [] },
        starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async () => {} }) satisfies MountHandle },
      });
      manager.attach("s1", scratch);
      const got = (await manager.prepare("s1")).map((p) => p.computer);
      const notes = manager.notes("s1").join("\n");
      await manager.endAll("done");
      return { got, notes };
    };
    const exfat = await run("exfat");
    expect(exfat.got).toEqual([]);
    expect(exfat.notes).toContain("MOSS's home folder is on a exfat volume, which can't keep live folders apart");
    expect((await run("msdos")).got).toEqual([]);
    expect((await run(undefined)).notes).toContain("the volume MOSS's home folder is on can't be read");
    expect((await run("apfs")).got).toEqual(["Studio"]);
    expect((await run("hfs")).got).toEqual(["Studio"]);
    expect(volumeOf(root)?.fstype).toBe("apfs"); // this Mac's temp folder
  });

  test("the older-install probe looks at the default homes and the renamed-from homes, at exactly <home>/run/core.sock (no shortening: a longer path can't listen at all)", () => {
    const renamed = renamedFromHomes("/Users/u");
    expect(renamed).toHaveLength(2);
    for (const h of renamed) expect(h.startsWith("/Users/u/.")).toBe(true);
    expect(olderInstallHomes("/Users/u")).toEqual(["/Users/u/.moss", "/Users/u/.moss-dev", ...renamed]);
    const long = `/Users/u/${"x".repeat(150)}/run`;
    expect(resolveEndpoint(long, "darwin").path).toBe(`${long}/core.sock`);
    expect(resolveEndpoint("/Users/u/.moss/run", "linux").path).toBe("/Users/u/.moss/run/core.sock");
  });

  // macOS only, as the rows above: records no other install sees, and more homes than are kept apart, both fail closed.
  darwinTest("condition 20 and the cap: unshared records give no session mount; 33 homes since boot none either (the person told once); 32 mount", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-")));
    dirs.push(root);
    const scratch = join(root, "scratch");
    mkdirSync(scratch);
    const registry = { list: () => [view("Alpha", { isMain: true }), view("Studio")], self: () => view("Alpha", { isMain: true }), watch: () => () => {} };
    const run = async (o: { shared?: boolean; others: number }) => {
      setOtherMossHomes(Array.from({ length: o.others }, (_, i) => `/u/other-${i}`));
      const told: string[] = [];
      const { manager } = engineMounts({
        os: "macos", mossHome: root, registry, live: new LiveMounts(), support: () => ({ scope: "session" }),
        verify: () => true, outlived: restartedSince, otherHomes: () => [], probe: async () => false,
        records: { thisBoot: () => [{ home: root, boot: "BOOT-2", denies: [root] }], everyHome: () => [] },
        ...(o.shared === undefined ? {} : { recordsShared: o.shared }), tellPerson: (l) => told.push(l),
        starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async () => {} }) satisfies MountHandle },
      });
      manager.attach("s1", scratch);
      const first = (await manager.prepare("s1")).map((p) => p.computer);
      await manager.prepare("s1");
      return { first, told, notes: manager.notes("s1").join("\n"), manager };
    };
    try {
      const unshared = await run({ shared: false, others: 0 });
      expect(unshared.first).toEqual([]);
      expect(unshared.notes).toContain("can't tell they keep its folders apart");
      const tooMany = await run({ shared: true, others: 30 }); // own + 2 defaults + 30 = 33
      expect(tooMany.first).toEqual([]);
      expect(tooMany.told).toEqual([TOO_MANY_HOMES_LINE]);
      expect(TOO_MANY_HOMES_LINE).toBe("Too many MOSS installs have started on this computer since it was last restarted. Folders from other computers come back after a restart.");
      const enough = await run({ shared: true, others: 29 }); // 32
      expect(enough.first).toEqual(["Studio"]);
      await enough.manager.endAll("done");
    } finally { setOtherMossHomes([]); }
  });

  test("the registry's changes reach the manager; this computer no longer main ends every mount", async () => {
    if (process.platform === "win32") return; // no session-scoped mount there yet (the guard says none)
    const scratch = join(realpathSync(mkdtempSync(join(tmpdir(), "engine-mounts-"))), "scratch");
    dirs.push(join(scratch, ".."));
    mkdirSync(scratch);
    let computers = [view("Alpha", { isMain: true }), view("Studio")];
    const listeners: (() => void)[] = [];
    const registry = { list: () => computers, self: () => computers[0]!, watch: (fn: () => void) => { listeners.push(fn); return () => {}; } };
    const ended: string[] = [];
    const live = new LiveMounts();
    const { manager } = engineMounts({
      os: hostOs(), mossHome: join(scratch, ".."), registry, live, support: () => ({ scope: "session" }),
      verify: () => true, outlived: restartedSince, otherHomes: () => [], probe: async () => false,
      records: { thisBoot: () => [{ home: realpathSync(join(scratch, "..")), boot: "BOOT-2", denies: [] }], everyHome: () => [] },
      starter: { byHandle: true, start: async () => ({ mountId: "m_00000001", gone: new Promise<string>(() => {}), end: async (r: string) => { ended.push(r); } }) satisfies MountHandle },
    });
    manager.attach("s1", scratch);
    expect((await manager.prepare("s1")).map((p) => p.computer)).toEqual(["Studio"]);
    computers = [computers[0]!, view("Studio", { state: "offline" })];
    listeners.forEach((f) => f());
    await Bun.sleep(1);
    expect(ended).toEqual(["Studio is off"]);
    computers = [view("Alpha", { isMain: true }), view("Studio")];
    listeners.forEach((f) => f());
    await manager.prepare("s1");
    computers = [view("Alpha", { isMain: false }), view("Studio")];
    listeners.forEach((f) => f());
    await Bun.sleep(1);
    expect(ended).toEqual(["Studio is off", "this computer is no longer main"]);
    expect(live.points()).toEqual([]);
  });
});
