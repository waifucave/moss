import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { attachDmg, attachedImages, BUSY_WAITS, createDmg, detachDmg, detachLeftover, diskImageState, diskutilAttachCommand, hdiutilAttachCommand, mountDmg, runWhileBusy, spawnRunner, unmountDmg, whileBusy, whileBusyCommand, type Runner } from "./disk-image";
import { darwinTest } from "../../packages/core/test/helpers/darwin-only";

/** A runner that answers by the command's tool, and keeps what it was asked. */
function runner(works: Record<string, boolean>, asked: string[][]): Runner {
  return (cmd) => {
    asked.push(cmd);
    const key = cmd[0] === "diskutil" ? `diskutil ${cmd[1]}` : `hdiutil ${cmd[1]}`;
    return works[key] === true ? { ok: true, why: "" } : { ok: false, why: `${cmd[0]} exit 1: ${key} refused` };
  };
}

describe("mounting a dmg (scripts/release/disk-image.ts)", () => {
  test("a new device at the mount point counts even when diskutil exits nonzero", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({}, asked), () => asked.length ? 42 : 1)).toEqual({ ok: true, why: "", tool: "diskutil" });
    expect(asked).toEqual([diskutilAttachCommand("/d/a.dmg", "/m")]);
  });

  test("diskutil image attach, read-only, not browsable, at the mount point; hdiutil only as the fallback", () => {
    expect(diskutilAttachCommand("/d/a.dmg", "/m")).toEqual(["diskutil", "image", "attach", "--mountOptions", "nobrowse", "--readOnly", "--mountPoint", "/m", "/d/a.dmg"]);
    expect(hdiutilAttachCommand("/d/a.dmg", "/m")).toEqual(["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", "/m", "/d/a.dmg"]);
  });

  test("where diskutil image mounts it, hdiutil is never asked", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({ "diskutil image": true }, asked))).toEqual({ ok: true, why: "", tool: "diskutil" });
    expect(asked.map((c) => c[0])).toEqual(["diskutil"]);
  });

  test("where diskutil image is missing or refuses, hdiutil mounts it and says so", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({ "hdiutil attach": true }, asked))).toEqual({ ok: true, why: "", tool: "hdiutil" });
    expect(asked.map((c) => c[0])).toEqual(["diskutil", "hdiutil"]);
  });

  test("an image neither opens answers with hdiutil's own words", () => {
    const asked: string[][] = [];
    expect(attachDmg("/d/a.dmg", "/m", runner({}, asked))).toEqual({ ok: false, why: "hdiutil exit 1: hdiutil attach refused", tool: "hdiutil" });
  });

  test("a detach is diskutil eject, then hdiutil detach, then hdiutil detach -force", () => {
    for (const [works, expected] of [
      [{ "diskutil eject": true }, ["diskutil eject /m"]],
      [{ "hdiutil detach": true }, ["diskutil eject /m", "hdiutil detach /m"]],
      [{}, ["diskutil eject /m", "hdiutil detach /m", "hdiutil detach /m -force"]],
    ] as const) {
      const asked: string[][] = [];
      detachDmg("/m", runner(works, asked));
      expect(asked.map((c) => c.join(" "))).toEqual([...expected]);
    }
  });

  test("a forced detach (the scan's) goes from the eject straight to hdiutil detach -force", () => {
    const asked: string[][] = [];
    expect(detachDmg("/m", runner({}, asked), { force: true }).ok).toBe(false);
    expect(asked.map((c) => c.join(" "))).toEqual(["diskutil eject /m", "hdiutil detach /m -force"]);
  });

  test("a refused detach whose volume is gone from the mount point did let go; one still there did not", () => {
    const at = (mounted: boolean) => (path: string) => (path === "/w/m" && mounted ? 42 : 1);
    expect(detachDmg("/w/m", runner({}, []), {}, at(false))).toEqual({ ok: true, why: "" });
    expect(detachDmg("/w/m", runner({}, []), {}, at(true)).ok).toBe(false);
  });

  const entry = (image: string, device: string, mount = "") => `image-path      : ${image}\nimage-alias     : /private${image}\nshadow-path     : <none>\n${device}\tGUID_partition_scheme\t\n${device}s1\tApple_HFS\t${mount}\n`;
  const table = (...entries: string[]) => ["framework       : 710\nimages          : 1\n", ...entries].join("================================================\n");

  test("the table says each image's file, its own device and where it is mounted", () => {
    expect(attachedImages(table(entry("/var/w/a.dmg", "/dev/disk4", "/private/var/w/m m"), entry("/private/var/w/b.dmg", "/dev/disk6")))).toEqual([
      { image: "/var/w/a.dmg", device: "/dev/disk4", mounts: ["/var/w/m m"] }, { image: "/var/w/b.dmg", device: "/dev/disk6", mounts: [] },
    ]);
    expect(attachedImages(table())).toEqual([]);
    expect(attachedImages("")).toEqual([]);
  });

  // The release scan's row on a Mac, twice: the volume was gone from the mount point, the image stayed attached, and letting go had answered that it had.
  test("an image whose volume let go and whose disk didn't is let go of by its device, and only then is it done", () => {
    for (const image of [undefined, "/var/w/a.dmg"]) {
      const asked: string[] = [];
      let now = table(entry("/var/w/a.dmg", "/dev/disk4", "/private/var/w/m"), entry("/var/w/other.dmg", "/dev/disk6"));
      const run: Runner = (cmd) => {
        asked.push(cmd.join(" "));
        if (cmd[1] === "eject") { now = now.replace("/private/var/w/m", ""); return { ok: false, why: "diskutil exit 1: Volume failed to eject" }; }
        if (cmd[2] !== "/dev/disk4") return { ok: false, why: "hdiutil exit 1: hdiutil: detach failed - No such file or directory" };
        now = table(entry("/var/w/other.dmg", "/dev/disk6"));
        return { ok: true, why: "" };
      };
      const gone = () => 1;
      expect(unmountDmg("/var/w/m", run, { force: true, ...(image === undefined ? {} : { image }) }, () => now, gone)).toEqual({ ok: true, why: "", tries: 1 });
      expect(asked).toEqual(["diskutil eject /var/w/m", "hdiutil detach /var/w/m -force", "hdiutil detach /dev/disk4 -force"]);
    }
  });

  test.skipIf(process.platform === "win32")("the image and the mount point are the same by whatever path they are given: through a link, relative, or with the image's file gone", () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), "moss-disk-image-paths-"))), dist = join(work, "dist"), link = join(work, "link");
    try {
      mkdirSync(join(dist, "m"), { recursive: true });
      writeFileSync(join(dist, "a.dmg"), "x");
      symlinkSync(dist, link);
      symlinkSync(join(dist, "a.dmg"), join(work, "latest.dmg"));
      /** What letting go asks for when the eject only takes the volume away. */
      const letGo = (mountpoint: string, image?: string, named = join(dist, "a.dmg")) => {
        const asked: string[] = [];
        let now = table(entry(named, "/dev/disk4", join(dist, "m")), entry(join(dist, "other.dmg"), "/dev/disk6"));
        const run: Runner = (cmd) => {
          asked.push(cmd.slice(0, 3).join(" "));
          if (cmd[1] === "eject") { now = now.replace(`Apple_HFS\t${join(dist, "m")}`, "Apple_HFS\t"); return { ok: true, why: "" }; }
          now = table();
          return { ok: true, why: "" };
        };
        return [unmountDmg(mountpoint, run, image === undefined ? {} : { image }, () => now).ok, asked.at(-1)];
      };
      const done = [true, "hdiutil detach /dev/disk4"];
      for (const image of [join(link, "a.dmg"), relative(process.cwd(), join(dist, "a.dmg")), join(work, "latest.dmg")]) expect([image, letGo(join(dist, "m"), image)]).toEqual([image, done]);
      for (const at of [join(link, "m"), relative(process.cwd(), join(dist, "m"))]) expect([at, letGo(at)]).toEqual([at, done]);
      expect(letGo(join(dist, "m"), join(dist, "a.dmg"), join(link, "a.dmg"))).toEqual(done);
      // Another image of the machine is another, whatever its name.
      expect(letGo(join(dist, "m"), join(dist, "other.dmg"))[1]).toBe("hdiutil detach /dev/disk6");
      expect(letGo(join(dist, "m"), join(work, "a.dmg"))[1]).toStartWith("diskutil eject");
      rmSync(join(dist, "a.dmg"));
      expect(letGo(join(dist, "m"), join(link, "a.dmg"))).toEqual(done);
    } finally { rmSync(work, { recursive: true, force: true }); }
  });

  test("an image that stays attached is said, one that went by itself meanwhile is done, and one mounted elsewhere is left alone", () => {
    const refuses = (asked: string[][]): Runner => (cmd) => { asked.push(cmd); return { ok: false, why: "hdiutil exit 1: no" }; };
    const held = table(entry("/var/w/a.dmg", "/dev/disk4"));
    expect(detachLeftover("/private/var/w/a.dmg", refuses([]), {}, () => held)).toEqual({ ok: false, why: "hdiutil exit 1: no" });
    let reads = 0;
    expect(detachLeftover("/var/w/a.dmg", refuses([]), {}, () => (reads++ === 0 ? held : table()))).toEqual({ ok: true, why: "" });
    const asked: string[][] = [];
    expect(detachLeftover("/var/w/a.dmg", refuses(asked), {}, () => table(entry("/var/w/a.dmg", "/dev/disk4", "/Volumes/A")))).toEqual({ ok: true, why: "" });
    expect(asked).toEqual([]);
  });

  darwinTest("a real image whose eject only unmounts it: no mount point names it any more, and it is let go of all the same", () => {
    const work = mkdtempSync(join(tmpdir(), "moss-disk-image-left-")), from = join(work, "from"), dmg = join(work, "a.dmg"), at = join(work, "m");
    const attached = () => attachedImages(String(spawnSync("hdiutil", ["info"], { encoding: "utf8" }).stdout)).filter((a) => a.image.endsWith(`${dmg.split("/").at(-2)}/a.dmg`));
    // What the machine did twice: the eject takes the volume away and then doesn't let go of the disk.
    const half: Runner = (cmd) => cmd[1] === "eject" ? (spawnRunner(["diskutil", "unmount", "force", cmd[2]!]), { ok: false, why: "diskutil exit 1: the disk stays" }) : spawnRunner(cmd);
    try {
      mkdirSync(from);
      mkdirSync(at);
      writeFileSync(join(from, "readme.txt"), "app bytes");
      expect(createDmg(from, dmg, "MOSS Left", spawnRunner)).toMatchObject({ ok: true });
      expect(mountDmg(dmg, at, spawnRunner)).toMatchObject({ ok: true });
      expect(attached()).toHaveLength(1);
      // By the mount point alone it counts as gone, with the image still attached.
      expect(detachDmg(at, half, { force: true })).toEqual({ ok: true, why: "" });
      expect(attached().map((a) => a.mounts)).toEqual([[]]);
      expect(unmountDmg(at, half, { force: true, image: dmg })).toMatchObject({ ok: true });
      expect(attached()).toEqual([]);
    } finally {
      for (const a of attached()) spawnRunner(["hdiutil", "detach", a.device, "-force"]);
      rmSync(work, { recursive: true, force: true });
    }
  }, 600_000);

  test("the command line entry (for scripts/try/verify.sh) answers a usage line and exit 1 when it is asked nothing it knows", () => {
    const r = spawnSync(process.execPath, [`${import.meta.dir}/disk-image.ts`, "frobnicate"], { encoding: "utf8" });
    expect([r.status, r.stderr.trim()]).toEqual([1, "usage: disk-image.ts attach <dmg> <mountpoint> | detach <mountpoint> | ask <hdiutil arguments> | run <command>"]);
  });
});

describe("a busy disk image is asked again, and only that", () => {
  const busy = { ok: false, why: "hdiutil exit 1: hdiutil: create failed - Resource busy" }, done = { ok: true, why: "" };
  /** What the answers come to, the waits taken and what the log says. */
  const ask = (answers: { ok: boolean; why: string }[], o: { waits?: number[]; holds?: () => string } = {}) => {
    const waited: number[] = [], log: string[] = [];
    let n = 0;
    const r = whileBusy("making a.dmg", () => answers[Math.min(n++, answers.length - 1)]!, { waits: [1_000, 2_000, 4_000], ...o, wait: (ms) => waited.push(ms), log: (l) => log.push(l) });
    return { r, waited, log };
  };

  test("busy twice, then done: three tries, each said", () => {
    expect(ask([busy, busy, done], { holds: () => "who holds it" })).toEqual({
      r: { ...done, tries: 3 }, waited: [1_000, 2_000],
      log: [`disk image: making a.dmg: "${busy.why}" (try 1); asked again in 1 s; now:\nwho holds it`, `disk image: making a.dmg: "${busy.why}" (try 2); asked again in 2 s`, "disk image: making a.dmg: done on try 3"],
    });
  });

  test("busy to the end: every wait taken, and it fails with the last answer", () => {
    const { r, waited, log } = ask([busy]);
    expect([r, waited]).toEqual([{ ...busy, tries: 4 }, [1_000, 2_000, 4_000]]);
    expect(log.at(-1)).toBe(`disk image: making a.dmg: still "${busy.why}" on try 4`);
  });

  test("the service's other word for it counts too; any other answer ends it at once, with nothing said, after a busy one as well", () => {
    const other = { ok: false, why: "hdiutil exit 1: hdiutil: create failed - No space left on device" };
    expect(ask([{ ok: false, why: "hdiutil exit 1: hdiutil: attach failed - Resource temporarily unavailable" }, done]).r.tries).toBe(2);
    expect(ask([other])).toEqual({ r: { ...other, tries: 1 }, waited: [], log: [] });
    expect(ask([busy, other]).r).toEqual({ ...other, tries: 2 });
    expect(ask([done])).toEqual({ r: { ...done, tries: 1 }, waited: [], log: [] });
  });

  // Run 49056933650: eleven minutes into a fresh runner the service still attached the simulator runtimes' images, and 15 s of waits ran out.
  test("by default the waits outlast a minute, and stay bounded", () => {
    const total = BUSY_WAITS.reduce((a, b) => a + b, 0);
    expect([total >= 60_000, total <= 120_000]).toEqual([true, true]);
  });

  test("an image is made anew: what is left of a refused try goes first", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-disk-image-")), out = join(dir, "a.dmg");
    try {
      writeFileSync(out, "half");
      let there: boolean | undefined;
      const asked: string[][] = [];
      expect(createDmg("/s", out, "MOSS Code", (cmd) => { there = existsSync(out); asked.push(cmd); return done; })).toMatchObject({ ok: true });
      expect([there, asked]).toEqual([false, [["hdiutil", "create", "-srcfolder", "/s", "-format", "UDZO", "-volname", "MOSS Code", out]]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // (electron-builder's own words, of the installer job of run 51828730111.)
  test.skipIf(process.platform === "win32")("a packaging step whose tool couldn't let go of its image is made again, at most twice; one that failed for anything else is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-disk-image-")), n = join(dir, "n");
    const step = (body: string) => ["/bin/sh", "-c", `echo x >> "${n}"; ${body}`];
    const tries = () => { const k = readFileSync(n, "utf8").length / 2; rmSync(n); return k; };
    const words = `echo 'dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn'"'"'t eject "disk33" - Resource busy' >&2`;
    const o = { wait: () => {}, log: () => {} };
    try {
      expect([runWhileBusy(step(`[ $(wc -l < "${n}") -ge 2 ] || { ${words}; exit 3; }`), o), tries()]).toEqual([0, 2]);
      expect([runWhileBusy(step(`${words}; exit 3`), o), tries()]).toEqual([3, 3]);
      expect([runWhileBusy(step("echo 'connect: Resource busy' >&2; exit 4"), o), tries()]).toEqual([4, 1]);
      const r = spawnSync(whileBusyCommand(["x"])[0]!, whileBusyCommand(step("echo out; exit 5")).slice(1), { encoding: "utf8" });
      expect([r.status, r.stdout.trim(), tries()]).toEqual([5, "out", 1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  test("what holds it is said by name, age and number only", () => {
    const out = diskImageState("image-path      : /tmp/x/MOSS-Code-1.0.0.dmg\n/dev/disk4s1  Apple_HFS  /tmp/x/m\n", [
      " 321 05:12 /System/Library/PrivateFrameworks/DiskImages.framework/Resources/diskimages-helper", "  77 00:01 hdiutil", " 500 01:00 /bin/zsh secret"].join("\n"), "p10\ncditto\np11\ncditto\np12\ncnode\n");
    for (const said of ["image-path      : /tmp/x/MOSS-Code-1.0.0.dmg", "diskimages-helper (pid 321, running 05:12)", "hdiutil (pid 77, running 00:01)", "  ditto (2)", "  node"]) expect(out).toContain(said);
    expect(out).not.toContain("zsh");
    expect(diskImageState("", "")).toBe("hdiutil info:\n  (nothing)\ndisk-image processes:\n  (none)\nfiles open on their volumes:\n  (none seen)");
  });
});
