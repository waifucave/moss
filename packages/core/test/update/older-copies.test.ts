// An older copy of a window program that a newer one replaced (src/update/older-copies.ts): it is asked to leave once; kept open, the
// newer copy is told in one plain line (no name of a file) and the older one is not asked again; left, nothing is said.
import { describe, expect, test } from "bun:test";
import { APP_METHODS } from "@waifucave/moss-protocol";
import { OlderCopies, olderOpenNotice } from "../../src/update/older-copies";

const settle = () => new Promise((r) => setTimeout(r, 5));

function world(answer: () => Promise<unknown>) {
  const asked: Array<{ connId: number; method: string; params: unknown }> = [];
  const told: Array<{ connId: number; params: { id: string; title: string; body: string } }> = [];
  const o = new OlderCopies({
    ask: async (connId, method, params) => { asked.push({ connId, method, params }); return answer(); },
    tell: (connId, params) => { told.push({ connId, params }); },
  });
  return { o, asked, told };
}

describe("the older copy of a window program", () => {
  test("Keep open: the newer copy is told in one plain line, and the older one is not asked again", async () => {
    const w = world(async () => ({ ok: true, kept: true }));
    w.o.retire({ connId: 1, program: "code" }, 2);
    await settle();
    expect(w.asked).toEqual([{ connId: 1, method: "app.quit", params: { reason: "update" } }]);
    expect(w.told).toEqual([{ connId: 2, params: { id: "older-window-open", title: "MOSS Code", body: "Another MOSS Code window is still open with unsaved work." } }]);
    // Another newer copy comes, or the same one dials again: no second question, no second line.
    w.o.retire({ connId: 1, program: "code" }, 3);
    await settle();
    expect(w.asked).toHaveLength(1);
    expect(w.told).toHaveLength(1);
    // Once it closes, a later copy of the program is a new story.
    w.o.closed(1);
    w.o.retire({ connId: 1, program: "code" }, 4);
    await settle();
    expect(w.asked).toHaveLength(2);
  });

  test("Quit anyway, or nothing unsaved: it answers plainly and leaves, and nothing is said to the newer copy", async () => {
    const w = world(async () => ({ ok: true }));
    w.o.retire({ connId: 1, program: "moss" }, 2);
    await settle();
    expect(w.asked).toHaveLength(1);
    expect(w.told).toEqual([]);
  });

  test("an older copy that never answers or is gone is no one's trouble; one asking is not asked twice meanwhile", async () => {
    let release: (v: unknown) => void = () => {};
    const w = world(() => new Promise((r) => { release = r; }));
    w.o.retire({ connId: 1, program: "moss" }, 2);
    w.o.retire({ connId: 1, program: "moss" }, 3);
    expect(w.asked).toHaveLength(1);
    release({ ok: true, kept: true });
    await settle();
    expect(w.told).toEqual([{ connId: 2, params: expect.objectContaining({ title: "MOSS" }) }]);
    const gone = world(async () => { throw new Error("closed"); });
    gone.o.retire({ connId: 1, program: "code" }, 2);
    await settle();
    expect(gone.told).toEqual([]);
  });

  test("the line names a program and nothing else, and the answer carries a flag only", () => {
    expect(olderOpenNotice("moss").body).toBe("Another MOSS window is still open with unsaved work.");
    const r = APP_METHODS.appQuit.result;
    expect(r.safeParse({ ok: true }).success).toBe(true);
    expect(r.safeParse({ ok: true, kept: true }).success).toBe(true);
    expect(r.safeParse({ ok: true, kept: "Sheets" }).success).toBe(false);
  });
});
