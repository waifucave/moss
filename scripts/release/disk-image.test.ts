import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { attachDmg, detachDmg, diskutilAttachCommand, hdiutilAttachCommand, type Runner } from "./disk-image";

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

  test("the command line entry (for scripts/try/verify.sh) answers a usage line and exit 1 when it is asked nothing it knows", () => {
    const r = spawnSync(process.execPath, [`${import.meta.dir}/disk-image.ts`, "frobnicate"], { encoding: "utf8" });
    expect([r.status, r.stderr.trim()]).toEqual([1, "usage: disk-image.ts attach <dmg> <mountpoint> | detach <mountpoint>"]);
  });
});
