// macOS: a session mount read back from the mount table (src/mount/macos-mounts.ts; the security review's condition
// 3): only an `nfs` entry mounted on exactly the point as made, from `localhost:/…` naming this mount's id. The live
// read only reads the table (nothing is mounted).
import { describe, expect, test } from "bun:test";
import { isMossNfs, macosEntryAt, macosMountIsAt, mountTable, type MountEntry } from "../../src/mount/macos-mounts";
import { darwinTest } from "../helpers/darwin-only";

const P = "/Users/someone/.moss/scratch/luna/home/Studio";
const h = { mountId: "m_AbCdEfGhIjKlMnOp" };
const at = (rows: MountEntry[]) => () => rows;

describe("a session mount read back", () => {
  test("this mount on exactly the point: yes", () => {
    expect(macosMountIsAt(P, h, at([{ fstype: "nfs", on: P, from: `localhost:/moss-${h.mountId}` }]))).toBe(true);
  });

  test("on another recorded path (the folder above renamed, a link followed), another id, another type, nothing, or something stacked: no", () => {
    expect(macosMountIsAt(P, h, at([{ fstype: "nfs", on: "/Users/someone/elsewhere/Studio", from: `localhost:/moss-${h.mountId}` }]))).toBe(false);
    expect(macosMountIsAt(P, h, at([{ fstype: "nfs", on: P, from: "localhost:/moss-m_other0000000000" }]))).toBe(false);
    expect(macosMountIsAt(P, h, at([{ fstype: "nfs", on: P, from: `server:/moss-${h.mountId}` }]))).toBe(false);
    expect(macosMountIsAt(P, h, at([{ fstype: "smbfs", on: P, from: `localhost:/moss-${h.mountId}` }]))).toBe(false);
    expect(macosMountIsAt(P, h, at([]))).toBe(false);
    expect(macosMountIsAt(P, h, at([{ fstype: "nfs", on: P, from: `localhost:/moss-${h.mountId}` }, { fstype: "nfs", on: P, from: "localhost:/x" }]))).toBe(false);
    expect(macosMountIsAt(P, h, () => undefined)).toBe(false);
  });

  darwinTest("the real table is read without waiting: the root volume is in it", () => {
    const t = mountTable();
    expect(t).toBeDefined();
    expect(t!.some((e) => e.on === "/")).toBe(true);
    // Each entry carries its f_fsid (two signed 32-bit words), as the forced unmount names it.
    const root = t!.find((e) => e.on === "/")!;
    expect(root.fsid?.length).toBe(2);
    expect(root.fsid!.every((v) => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31)).toBe(true);
    expect(root.fsid).not.toEqual([0, 0]);
  });

  test("the one entry on a point, and whether it is a MOSS helper's", () => {
    const ours: MountEntry = { fstype: "nfs", on: P, from: `localhost:/moss-${h.mountId}-00ff`, fsid: [1, 2] };
    expect(macosEntryAt(P, at([ours]))).toEqual(ours);
    expect(macosEntryAt(P, at([ours, { fstype: "nfs", on: P, from: "localhost:/x" }]))).toBeUndefined(); // stacked
    expect(macosEntryAt(P, at([]))).toBeUndefined();
    expect(isMossNfs(ours)).toBe(true);
    expect(isMossNfs({ fstype: "nfs", on: P, from: "server:/moss-x" })).toBe(false);
    expect(isMossNfs({ fstype: "smbfs", on: P, from: "localhost:/moss-x" })).toBe(false);
  });
});
