// Saving an edited mesh: a new file next to the original, never over a file; the original untouched.
import { describe, expect, test } from "bun:test";
import { editedPath, MeshSaves, NO_PLACE } from "../host/save-mesh";

const glb = (text = "payload") => Buffer.concat([Buffer.from("glTF"), Buffer.from([2, 0, 0, 0, 0, 0, 0, 0]), Buffer.from(text)]);
const pieces = (b: Buffer, size = 8) => { const out: string[] = []; for (let i = 0; i < b.length; i += size) out.push(b.subarray(i, i + size).toString("base64")); return out; };

function setup(existing: string[] = ["home/Mac/m/chair.glb"]) {
  const files = new Map<string, Buffer>(existing.map((p) => [p, Buffer.from("original")]));
  const saves = new MeshSaves(() => ({
    stat: async (p) => (files.has(p) ? { type: "file" } : null),
    write: async (p, d) => { files.set(p, Buffer.from(d)); },
  }));
  const send = async (id: string, path: string | null | undefined, bytes: Buffer, size = 8) => {
    const ps = pieces(bytes, size);
    let r: Awaited<ReturnType<MeshSaves["piece"]>> = { ok: true };
    for (let i = 0; i < ps.length; i++) r = await saves.piece({ id, seq: i, last: i === ps.length - 1, data: ps[i], path });
    return r;
  };
  return { files, saves, send };
}

describe("the edited name", () => {
  test("name-edited.glb beside the original, then -2, -3 for a taken name, and an edited file edits to the same family", async () => {
    const taken = new Set(["home/Mac/m/chair-edited.glb"]);
    const exists = async (p: string) => taken.has(p);
    expect(await editedPath("home/Mac/m/chair.glb", exists)).toBe("home/Mac/m/chair-edited-2.glb");
    expect(await editedPath("home/Mac/m/table.obj", exists)).toBe("home/Mac/m/table-edited.glb");
    expect(await editedPath("home/Mac/m/chair-edited.glb", exists)).toBe("home/Mac/m/chair-edited-2.glb");
    expect(await editedPath("grant:abc", exists)).toBeUndefined();
    expect(await editedPath(null, exists)).toBeUndefined();
  });
});

describe("a save", () => {
  test("writes a new file in pieces, answers with its path, and leaves the original as it was", async () => {
    const t = setup();
    const r = await t.send("a", "home/Mac/m/chair.glb", glb("edited mesh bytes"));
    expect(r).toEqual({ ok: true, path: "home/Mac/m/chair-edited.glb", bytes: glb("edited mesh bytes").length });
    expect(t.files.get("home/Mac/m/chair-edited.glb")!.equals(glb("edited mesh bytes"))).toBe(true);
    expect(t.files.get("home/Mac/m/chair.glb")!.toString()).toBe("original");
  });

  test("an existing name gets a suffix: nothing is overwritten", async () => {
    const t = setup(["home/Mac/m/chair.glb", "home/Mac/m/chair-edited.glb"]);
    const r = await t.send("b", "home/Mac/m/chair.glb", glb());
    expect(r).toMatchObject({ ok: true, path: "home/Mac/m/chair-edited-2.glb" });
    expect(t.files.get("home/Mac/m/chair-edited.glb")!.toString()).toBe("original");
  });

  test("a shape or a picked file has no place to sit beside: refused, nothing written", async () => {
    const t = setup();
    for (const path of [null, undefined, "grant:xyz"]) expect(await t.send(`c${String(path)}`, path, glb())).toEqual({ ok: false, error: NO_PLACE });
    expect([...t.files.keys()]).toEqual(["home/Mac/m/chair.glb"]);
  });

  test("two saves of one model at the same moment are two files", async () => {
    const t = setup();
    const both = await Promise.all([t.send("one", "home/Mac/m/chair.glb", glb("first")), t.send("two", "home/Mac/m/chair.glb", glb("second"))]);
    expect(both.map((r) => (r.ok ? r.path : r.error)).sort()).toEqual(["home/Mac/m/chair-edited-2.glb", "home/Mac/m/chair-edited.glb"]);
    expect([...t.files.values()].map(String).filter((x) => /first|second/.test(x))).toHaveLength(2);
  });

  test("while the folder can't be read nothing is written, and the save says why", async () => {
    const written: string[] = [];
    const saves = new MeshSaves(() => ({ stat: async () => { throw new Error("the environment isn't reachable"); }, write: async (p) => void written.push(p) }));
    expect(await saves.piece({ id: "a", seq: 0, last: true, data: glb().toString("base64"), path: "home/Mac/m/chair.glb" })).toEqual({ ok: false, error: "the file could not be written: the environment isn't reachable" });
    expect(written).toEqual([]);
  });

  test("a lost piece, bytes that are not a glb, and nonsense are refused with nothing written", async () => {
    const t = setup();
    expect(await t.saves.piece({ id: "d", seq: 0, last: false, data: "AAAA", path: "home/Mac/m/chair.glb" })).toEqual({ ok: true });
    expect(await t.saves.piece({ id: "d", seq: 2, last: true, data: "AAAA", path: "home/Mac/m/chair.glb" })).toMatchObject({ ok: false, error: expect.stringContaining("lost") });
    expect(await t.send("e", "home/Mac/m/chair.glb", Buffer.from("not a glb at all, just text"))).toMatchObject({ ok: false, error: expect.stringContaining("not a glb") });
    expect(await t.saves.piece({ nope: 1 })).toMatchObject({ ok: false });
    expect([...t.files.keys()]).toEqual(["home/Mac/m/chair.glb"]);
  });
});
