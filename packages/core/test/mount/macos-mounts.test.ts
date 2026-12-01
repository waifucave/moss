// macOS: a session mount read back from the mount table (src/mount/macos-mounts.ts; the security review's condition
// 3): only an `nfs` entry mounted on exactly the point as made, from `localhost:/…` naming this mount's id. The live
// read only reads the table (nothing is mounted).
import { describe, expect, test } from "bun:test";
import { macosMountIsAt, mountTable, type MountEntry } from "../../src/mount/macos-mounts";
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
  });
});
