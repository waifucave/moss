// Which document a call works on (host/tools.ts `place`, host/headless.ts): each session has its own copy of each file it works on
// without a panel, a path means that file and no other, an answer says which document it was, a file that is there is only replaced when
// the call says so, and what the person has open and unsaved in a panel is never touched by any of it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { SaveGuards } from "../host/files";
import { COPY_IDLE_MS } from "../shared/desks";
import { Headless, type Runner } from "../host/headless";
import { runTool, type ToolDeps } from "../host/tools";
import type { PanelState } from "../shared/wire";
import { makePackage } from "./package";

const root = mkdtempSync(join(tmpdir(), "office-own-copy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A workbook whose bytes say whose it is and what was done to it: `A`, `A+one`, … */
const book = (says: string) => makePackage({ format: "xlsx", parts: [], loose: [{ path: "custom/says.txt", data: `SAYS[${says}]` }] });
const saysOf = (b: Uint8Array | undefined): string => /SAYS\[([^\]]*)\]/.exec(new TextDecoder("latin1").decode(b ?? new Uint8Array()))?.[1] ?? "?";

/** The command-line program's stand-in: `run` adds the command's name to what the copy says, `convert` copies it, `info` reads it. */
const program: Runner = async (_p, args, cwd) => {
  const read = (name: string) => new Uint8Array(readFileSync(join(cwd, name)));
  if (args[0] === "run" && args.includes("--out")) writeFileSync(join(cwd, args.at(-1)!), await book(`${saysOf(read(args[2]!))}+${args[4]!.split("=")[0]}`));
  if (args[0] === "convert") writeFileSync(join(cwd, args[2]!), read(args[1]!));
  const query = args.at(-1)!.startsWith("sheet.read=") ? (JSON.parse(args.at(-1)!.slice("sheet.read=".length)) as { range?: string }) : undefined;
  if (query !== undefined) return { code: 0, stdout: JSON.stringify({ command: "sheet.read", result: { range: query.range ?? "A1", sheet: "Sheet1", values: [[saysOf(read(args[2]!))]] } }), stderr: "" };
  return { code: 0, stdout: args[0] === "info" ? saysOf(read(args.at(-1)!)) : "{}", stderr: "" };
};

let clock = 0;
async function world(names: string[] = ["A", "B"]) {
  const store = new Map<string, Uint8Array>();
  for (const n of names) store.set(`home/${n}.xlsx`, await book(n));
  const pieced = fakePiecedWrites(store, () => false);
  const files = {
    writeBegin: async (path: string) => pieced.writeBegin(path), writePiece: pieced.writePiece, writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
    stat: async (path: string) => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => store.get(path)!.slice(o?.offset ?? 0, o?.length === undefined ? undefined : (o.offset ?? 0) + o.length),
  };
  const frames = new Frames(), guards = new SaveGuards(), tmpRoot = mkdtempSync(join(root, "w-"));
  const headless = new Headless({ files, guards, run: program, tmpRoot, platform: "linux", confirm: async () => true, now: () => clock,
    downloads: { list: async () => ["gridcraft-cli-linux-x64"], status: async () => ({ state: "ready", size: 1 }), fetch: async () => ({ base: "" }), program: async () => ({ path: "/p", dir: "/" }) } });
  const as = (session: string) => async (tool: string, args: Record<string, unknown> = {}) => {
    const d: ToolDeps = { frames, files, guards, headless, checkWaitMs: 0, downloads: { status: async () => ({ state: "absent", size: 1 }) }, caller: async () => session };
    const r = await runTool(d, tool, { app: "sheets", ...args });
    return `${r.isError === true ? "error: " : ""}${r.content.map((c) => (c.type === "text" ? c.text : "[picture]")).join("\n")}`;
  };
  /** A panel of `session`'s that shows `name`; its editor answers, and `asked` is what it was asked. */
  const panel = async (session: string, name: string, patch: Partial<PanelState> = {}, args: unknown[] = []) => {
    const pair = await channelPair("office", { app: "gridcraft", session });
    frames.add(pair.host, pair.host.meta);
    const asked: string[] = [];
    pair.ui.on(async (msg, _b, reply) => {
      const m = msg as { op: string; method?: string; args?: unknown[] };
      asked.push(m.method ?? m.op);
      if (m.method === "request" && m.args?.[0] === "sheet.read") {
        args.push(m.args);
        return void (await reply?.({ result: { range: "A1:B2", sheet: "Sheet1", values: [[1, 2], [3, 4]] } }));
      }
      if (m.op === "copy") return void (await reply?.({ name: "copy" }, await book(`${name}'s panel`)));
      await reply?.(m.op === "open" ? (patch.dirty === true ? { opened: false, reason: `${name}.xlsx has unsaved changes`, unsaved: true } : { opened: true }) : m.op === "save" ? { saved: true, name: `${name}.xlsx`, to: `home/${name}.xlsx` } : { result: m.method === "screenshot" ? { data: "iVBORw0KGgo=" } : { ok: true } });
    });
    await pair.ui.request({ op: "state", state: { app: "gridcraft", session, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, name: `${name}.xlsx`, target: `home/${name}.xlsx`, ...patch } satisfies PanelState });
    return asked;
  };
  return { store, says: (n: string) => saysOf(store.get(`home/${n}`)), one: as("s_1"), two: as("s_2"), panel, copies: () => readdirSync(tmpRoot).length, headless };
}

describe("one working copy per session and file", () => {
  test("two sessions with a file each: a command without a path changes the caller's own, and a save writes it to its own file", async () => {
    const w = await world();
    await w.one("OfficeOpen", { path: "home/A.xlsx" });
    await w.two("OfficeOpen", { path: "home/B.xlsx" });
    expect(await w.one("OfficeExecute", { command: "one" })).toStartWith("In A.xlsx (without the panel):");
    expect(await w.two("OfficeExecute", { command: "two" })).toStartWith("In B.xlsx (without the panel):");
    expect(await w.one("OfficeSave", { path: "home/A.xlsx" })).toStartWith("Saved A.xlsx");
    expect(await w.two("OfficeSave")).toStartWith("Saved B.xlsx");
    expect([w.says("A.xlsx"), w.says("B.xlsx")]).toEqual(["A+one", "B+two"]);
  });

  test("another session's unsaved edits stand in nobody's way, and are never in what it opens", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    expect(await w.two("OfficeOpen", { path: "home/B.xlsx" })).toStartWith("Opened B.xlsx");
    expect(await w.two("OfficeOpen", { path: "home/A.xlsx" })).toEndWith(" Session s_1 has unsaved changes to this file, made on a copy of its own: they aren't in it.");
    expect(await w.two("OfficeInspect")).toBe("In A.xlsx (without the panel):\nA");
    expect(await w.one("OfficeInspect")).toBe("In A.xlsx (without the panel):\nA+one");
    const s = JSON.parse(await w.two("OfficeStatus")) as { withoutPanel: { sheets: Record<string, unknown> } };
    expect(s.withoutPanel.sheets).toMatchObject({ file: "home/A.xlsx", unsaved: false, unsavedInOtherSessions: [{ session: "s_1", file: "home/A.xlsx" }] });
  });

  test("both edit one file: the first save stands, the second is refused naming the session that saved; replace: true writes over it", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    await w.two("OfficeExecute", { command: "two", path: "home/A.xlsx" });
    expect(await w.two("OfficeSave")).toStartWith("Saved A.xlsx");
    expect(await w.one("OfficeSave")).toStartWith("error: Not saved: A.xlsx was saved by session s_2 after it was opened or last saved here, and this save would undo that.");
    expect(w.says("A.xlsx")).toBe("A+two");
    expect(await w.one("OfficeSave", { replace: true })).toStartWith("Saved A.xlsx");
    expect(w.says("A.xlsx")).toBe("A+one");
  });

  test("the file changed on disk by something other than Office: the save is refused and the change stands; the same content again refuses nothing", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    w.store.set("home/A.xlsx", (await book("A")).slice());
    expect(await w.one("OfficeSave")).toStartWith("Saved A.xlsx");
    await w.one("OfficeExecute", { command: "two" });
    w.store.set("home/A.xlsx", await book("A by the person"));
    const refused = "error: Not saved: A.xlsx was changed on disk by something other than Office after it was opened or last saved here, and this save would undo that. OfficeOpen it with discard: true to start from the file as it is now, save at a path of its own, or pass replace: true to write over it.";
    expect(await w.one("OfficeSave")).toBe(refused);
    expect(await w.one("OfficeSave", { path: "home/A.xlsx" })).toBe(refused);
    expect(w.says("A.xlsx")).toBe("A by the person");
    expect(await w.one("OfficeSave", { path: "home/Beside.xlsx" })).toStartWith("Saved Beside.xlsx");
    expect(await w.one("OfficeSave", { replace: true })).toStartWith("Saved A.xlsx");
    expect([w.says("A.xlsx"), w.says("Beside.xlsx")]).toEqual(["A+one+two", "A+one+two"]);
  });

  test("a session's edits to one file are kept while it opens another, and are saved by that file's path", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    expect(await w.one("OfficeOpen", { path: "home/B.xlsx" })).toEndWith(" Your unsaved changes to A.xlsx are kept: OfficeSave with that file's path writes them.");
    expect(await w.one("OfficeOpen", { path: "home/A.xlsx" })).toStartWith("error: A.xlsx is open already, with changes of this session that aren't saved.");
    expect(await w.one("OfficeSave", { path: "home/A.xlsx" })).toStartWith("Saved A.xlsx");
    expect([w.says("A.xlsx"), w.says("B.xlsx")]).toEqual(["A+one", "B"]);
  });

  test("a copy with nothing unsaved goes when its session opens another file, or after an hour; one with edits stays", async () => {
    const w = await world(["A", "B", "C"]);
    await w.one("OfficeOpen", { path: "home/A.xlsx" });
    await w.one("OfficeOpen", { path: "home/B.xlsx" });
    expect(w.copies()).toBe(1);
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    clock += COPY_IDLE_MS + 1;
    await w.two("OfficeOpen", { path: "home/C.xlsx" });
    expect(w.copies()).toBe(2);
    clock += COPY_IDLE_MS + 1;
    await w.one("OfficeOpen", { path: "home/B.xlsx" });
    expect(await w.one("OfficeInspect", { path: "home/A.xlsx" })).toBe("In A.xlsx (without the panel):\nA+one");
    expect(await w.two("OfficeExecute", { command: "x" })).toStartWith("error: no Sheets document is open without the panel");
  });
});

describe("a path means that file and no other", () => {
  test("while the panel shows B, a call about A is refused with B named, and the panel's editor is asked nothing", async () => {
    const w = await world();
    const asked = await w.panel("s_1", "B");
    for (const [tool, args] of [["OfficeExecute", { command: "x" }], ["OfficeInspect", {}], ["OfficeInspect", { what: "ui" }], ["OfficeCommands", {}]] as const)
      expect([tool, await w.one(tool, { ...args, path: "home/A.xlsx" })]).toEqual([tool, "error: A.xlsx isn't the document in the Sheets panel: that is B.xlsx. Nothing was done. Leave out path to work on B.xlsx, or OfficeOpen A.xlsx first."]);
    expect(asked).toEqual([]);
    expect(await w.one("OfficeExecute", { command: "x", path: "home/./b.xlsx" })).toStartWith("In B.xlsx (the Sheets panel):");
    expect(asked).toEqual(["execute"]);
  });

  test("a session with a copy of A goes on with it by its path while the panel shows B; without a path it is asked which one", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    const asked = await w.panel("s_1", "B");
    expect(await w.one("OfficeExecute", { command: "more", path: "home/A.xlsx" })).toStartWith("In A.xlsx (without the panel):");
    const which = "error: two documents are open for this session: B.xlsx in the Sheets panel, and a copy of A.xlsx without the panel (with changes that aren't saved). Nothing was done: say which with its path.";
    expect(await w.one("OfficeExecute", { command: "x" })).toBe(which);
    expect(await w.one("OfficeSave")).toBe(which);
    expect(asked).toEqual([]);
    expect(await w.one("OfficeSave", { path: "home/A.xlsx" })).toStartWith("Saved A.xlsx");
    expect(await w.one("OfficeSave", { path: "home/B.xlsx" })).toBe("Saved B.xlsx to home/B.xlsx.");
    expect(w.says("A.xlsx")).toBe("A+one+more");
    // Once a call has named the panel's file, one without a path means it.
    expect(await w.one("OfficeExecute", { command: "x", path: "home/B.xlsx" })).toStartWith("In B.xlsx (the Sheets panel):");
    expect(await w.one("OfficeExecute", { command: "x" })).toStartWith("In B.xlsx (the Sheets panel):");
  });

  test("a session with a copy and no panel of its own stays on its copy, whatever panel another session has open", async () => {
    const w = await world();
    await w.one("OfficeOpen", { path: "home/A.xlsx" });
    const asked = await w.panel("s_2", "B");
    expect(await w.one("OfficeExecute", { command: "one" })).toStartWith("In A.xlsx (without the panel):");
    expect(await w.one("OfficeSave")).toStartWith("Saved A.xlsx");
    expect(asked).toEqual([]);
  });

  test("a session with no panel names a file nobody has open while another session's panel shows B: it gets its own copy", async () => {
    const w = await world();
    const asked = await w.panel("s_2", "B", { dirty: true });
    expect(await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" })).toStartWith("In A.xlsx (without the panel):");
    expect(await w.one("OfficeSave")).toStartWith("Saved A.xlsx");
    expect([w.says("A.xlsx"), w.says("B.xlsx"), asked]).toEqual(["A+one", "B", []]);
  });
});

describe("a session with no panel opens a file while another session's panel is in view", () => {
  test("it gets its own copy and the panel keeps its document; the answer says so, and how to show it", async () => {
    const w = await world();
    const asked = await w.panel("s_2", "B");
    const said = await w.one("OfficeOpen", { path: "home/A.xlsx" });
    expect(said).toStartWith("Opened A.xlsx with GridCraft's command-line program");
    expect(said).toEndWith("The person doesn't see it: OfficeOpen with show: true opens it in the Sheets panel of session s_2, in place of B.xlsx.");
    expect(asked).toEqual([]);
    expect(await w.one("OfficeExecute", { command: "one" })).toStartWith("In A.xlsx (without the panel):");
  });

  test("with show: true it is shown there, and the answer names the panel; with unsaved work there it is refused, and nothing moves", async () => {
    const w = await world();
    const asked = await w.panel("s_2", "B");
    expect(await w.one("OfficeOpen", { path: "home/A.xlsx", show: true })).toStartWith("Opened A.xlsx in the Sheets panel of session s_2.");
    expect(asked).toEqual(["open"]);
    const v = await world();
    const theirs = await v.panel("s_2", "B", { dirty: true });
    expect(await v.one("OfficeOpen", { path: "home/A.xlsx", show: true })).toBe("error: A.xlsx wasn't opened: B.xlsx has unsaved changes. Save it first, or pass discard: true to replace it.");
    expect(theirs).toEqual(["open"]);
    expect(v.copies()).toBe(0);
  });

  test("a file that panel has open already is neither opened again nor copied; a session with its own panel opens in it, as before", async () => {
    const w = await world();
    const asked = await w.panel("s_2", "B");
    expect(await w.one("OfficeOpen", { path: "home/B.xlsx" })).toBe("B.xlsx is open already in the Sheets panel of session s_2, so no copy was made: a call with its path works there, in front of the person.");
    expect([asked, w.copies()]).toEqual([[], 0]);
    expect(await w.two("OfficeOpen", { path: "home/A.xlsx" })).toStartWith("Opened A.xlsx in Sheets.");
    expect(asked).toEqual(["open"]);
  });

  test("with show: true and no panel open it waits for one; without it a file waiting for a session's own panel is never handed to another's document", async () => {
    const w = await world();
    expect(await w.one("OfficeOpen", { path: "home/A.xlsx", show: true })).toStartWith("A.xlsx will open in Sheets when its panel opens. Ask the person to open the Sheets panel");
    const asked = await w.panel("s_2", "B");
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(["open"]);
    const v = await world(["A", "B", "C", "D"]);
    const own = await v.panel("s_1", "A", { hidden: true });
    const before = await v.panel("s_2", "B");
    expect(await v.one("OfficeOpen", { path: "home/C.xlsx" })).toStartWith("C.xlsx will open in Sheets when its panel is showing.");
    const after = await v.panel("s_3", "D");
    await new Promise((r) => setTimeout(r, 20));
    expect([own, before, after]).toEqual([[], [], []]);
  });
});

describe("the first line says which document", () => {
  test("the file, and the session when the panel isn't the caller's own", async () => {
    const w = await world();
    await w.panel("s_2", "B");
    for (const [tool, args] of [["OfficeExecute", { command: "x" }], ["OfficeInspect", {}], ["OfficeRequest", { method: "cell.get" }], ["OfficeScreenshot", {}]] as const) {
      expect([tool, (await w.two(tool, args)).split("\n")[0]]).toEqual([tool, "In B.xlsx (the Sheets panel):"]);
      expect([tool, (await w.one(tool, args)).split("\n")[0]]).toEqual([tool, "In B.xlsx (the Sheets panel of session s_2):"]);
    }
    expect(await w.one("OfficeSave")).toBe("Saved B.xlsx to home/B.xlsx (the Sheets panel of session s_2).");
  });
});

describe("reading cells", () => {
  test("OfficeInspect reads them in the panel and on a copy, as a query and nothing else; the copy stays unchanged", async () => {
    const w = await world();
    const args: unknown[] = [];
    await w.panel("s_2", "B", {}, args);
    expect(await w.two("OfficeInspect", { what: "cells", params: { range: "A1:B2", formulas: true, command: "cell.set", input: "x" } })).toBe('In B.xlsx (the Sheets panel):\n{"sheet": "Sheet1", "range": "A1:B2", "values": [\n[1,2],\n[3,4]\n]}');
    expect(args).toEqual([["sheet.read", { range: "A1:B2", formulas: true }]]);
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    expect(await w.one("OfficeInspect", { what: "cells", path: "home/A.xlsx" })).toBe('In A.xlsx (without the panel):\n{"sheet": "Sheet1", "range": "A1", "values": [\n["A+one"]\n]}');
    await w.one("OfficeSave");
    expect(w.says("A.xlsx")).toBe("A+one");
    expect(await w.one("OfficeInspect", { app: "documents", what: "cells" })).toBe('error: cells are read in Sheets; Documents has none: use what: "document"');
  });
});

describe("OfficeStatus names the last save", () => {
  test("which file, whose and how long ago: another session's save isn't taken for one's own", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    await w.one("OfficeSave");
    const last = async (who: typeof w.one) => (JSON.parse(await who("OfficeStatus")) as { lastSave: unknown }).lastSave;
    const bytes = w.store.get("home/A.xlsx")!.length;
    expect(await last(w.one)).toEqual({ file: "home/A.xlsx", bytes, by: "this session", ago: "0 s" });
    expect(await last(w.two)).toEqual({ file: "home/A.xlsx", bytes, by: "session s_1", ago: "0 s" });
  });
});

describe("a file that is there is only replaced when the call says so", () => {
  const there = "error: Not saved: C.xlsx is already there and isn't the open document. Pass replace: true to write over it, or give another path.";
  test("from a panel and without one: refused, nothing written; written with replace: true; a new path and the document's own file need nothing", async () => {
    const w = await world(["A", "B", "C"]);
    await w.one("OfficeOpen", { path: "home/A.xlsx" });
    expect(await w.one("OfficeSave", { path: "home/C.xlsx" })).toBe(there);
    expect(w.says("C.xlsx")).toBe("C");
    expect(await w.one("OfficeSave", { path: "home/C.xlsx", replace: true })).toBe(`Saved C.xlsx (${w.store.get("home/C.xlsx")!.length} bytes) at home/C.xlsx. A.xlsx stays the open document.`);
    expect(w.says("C.xlsx")).toBe("A");
    expect(await w.one("OfficeSave", { path: "home/New.xlsx" })).toStartWith("Saved New.xlsx");
    expect(await w.one("OfficeSave", { path: "home/A.xlsx" })).toStartWith("Saved A.xlsx");
    const asked = await w.panel("s_2", "B");
    expect(await w.two("OfficeSave", { path: "home/C.xlsx" })).toBe(there);
    expect(asked).toEqual([]);
    expect(await w.two("OfficeSave", { path: "home/C.xlsx", replace: true })).toStartWith("Saved C.xlsx");
    expect(w.says("C.xlsx")).toBe("B's panel");
  });
});

describe("what the person has open and unsaved in a panel", () => {
  test("no call writes over it, changes it or puts another document in its place", async () => {
    const w = await world();
    await w.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    const asked = await w.panel("s_2", "B", { dirty: true });
    expect(await w.one("OfficeSave", { path: "home/B.xlsx", replace: true })).toBe("error: Not saved: B.xlsx is open in the Sheets panel of session s_2, and a copy is never written over an open file. Give another path.");
    expect(await w.one("OfficeExecute", { command: "x" })).toStartWith("In A.xlsx (without the panel):");
    expect(await w.one("OfficeSave")).toStartWith("Saved A.xlsx");
    expect(await w.two("OfficeExecute", { command: "x", path: "home/A.xlsx" })).toContain("that is B.xlsx. Nothing was done.");
    expect(asked).toEqual([]);
    expect(w.says("B.xlsx")).toBe("B");
    // The same file, edited by a session before the person opened it: neither side's edits are written over the other's.
    const v = await world();
    await v.one("OfficeExecute", { command: "one", path: "home/A.xlsx" });
    const theirs = await v.panel("s_2", "A", { dirty: true });
    for (const [tool, args] of [["OfficeSave", {}], ["OfficeSave", { path: "home/A.xlsx", replace: true }], ["OfficeExecute", { command: "x" }]] as const) expect(await v.one(tool, args)).toStartWith("error: A.xlsx is open in the Sheets panel, and the edits made to it without the panel aren't saved");
    expect(theirs).toEqual([]);
    expect(v.says("A.xlsx")).toBe("A");
  });
});
