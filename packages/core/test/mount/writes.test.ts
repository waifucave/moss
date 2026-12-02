// Writes around a command (src/mount/writes.ts, lane XC's engine slice 3): off until the per-command callback exists;
// on, the grants asked before the command for the folders it names, taken by exactly that call, let go after it with
// the note; the holder's no is "no grant"; a level change or the session's end lets every grant of it go.
import { describe, expect, test } from "bun:test";
import { ContractError } from "../../src/contracts/common";
import { MountWrites, type MountWritesDeps } from "../../src/mount/writes";

function make(o: { on?: boolean; refuse?: string } = {}) {
  const asked: string[] = [];
  const ungranted: string[] = [];
  let n = 0;
  const d: MountWritesDeps = {
    os: "linux", on: () => o.on ?? true, folders: () => ["Studio"], isFolder: async (_s, p) => p === "home/Studio/proj",
    grant: async (_s, c, folder, command) => {
      asked.push(`${c} ${folder} ${command}`);
      if (o.refuse !== undefined) throw new ContractError("refused", "no", { reason: o.refuse });
      return { grant: `mg_${++n}`, expiresAt: 1e15 };
    },
    ungrant: async (_c, g) => { ungranted.push(g); }, now: () => 0,
  };
  return { w: new MountWrites(d), asked, ungranted };
}
const signal = new AbortController().signal;
const cmd = "cp out.txt home/Studio/proj/out.txt";

describe("writes around a command", () => {
  test("off: nothing asked, nothing taken", async () => {
    const { w, asked } = make({ on: false });
    await w.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    expect(asked).toEqual([]);
    expect(w.take("b_luna", "t1", cmd, "c1")).toEqual([]);
  });

  test("on: the named folder asked before; taken by exactly that call; let go after, with the note", async () => {
    const { w, asked, ungranted } = make();
    await w.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    expect(asked).toEqual([`Studio home/Studio/proj ${cmd}`]);
    expect(w.take("b_luna", "t1", `${cmd}; rm -rf home/Studio`, "c1")).toEqual([]); // another command text: none
    expect(w.take("b_luna", "t1", cmd, "c1").map((g) => g.folder)).toEqual(["home/Studio/proj"]);
    w.refused.add("b_luna", { computer: "Studio", path: "home/Studio/other/x", why: "no_grant" });
    const note = await w.after({ session: "b_luna", toolUseId: "t1", command: cmd, liveKey: "c1" });
    expect(ungranted).toEqual(["mg_1"]);
    expect(note).toContain("1 change through the live folder was refused (home/Studio/other/x)");
  });

  test("the holder's no (read_only, not_granted): no grant, no error", async () => {
    const { w } = make({ refuse: "not_granted" });
    await w.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    expect(w.take("b_luna", "t1", cmd, "c1")).toEqual([]);
  });

  test("the session's level changed or it ended: every grant of it let go", async () => {
    const { w, ungranted } = make();
    await w.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    w.take("b_luna", "t1", cmd, "c1");
    await w.dropSession("b_luna");
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.grants.anyLive(["b_luna"], "Studio")).toBe(false);
  });
});
