// The Office tools with no panel showing: the app's command-line program does the work on a copy, asked for (a sealed card) before
// it is downloaded, the file written back through the save guard, and a file a panel holds is never touched. The program is a
// stand-in that edits the copy the way a real one would; one test starts a real process to see what it is given.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { SaveGuards } from "../host/files";
import { Headless, programPath, spawnProgram, type Runner } from "../host/headless";
import { runTool, type ToolDeps, type ToolResult } from "../host/tools";
import { CLI_SIZES, type AppId } from "../shared/apps";
import type { PanelState } from "../shared/wire";
import { CT, makePackage } from "./package";

const temps: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "office-headless-test-")); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
const picture = { path: "xl/media/pic.png", rel: "image", ct: CT.png, data: new Uint8Array(64).fill(7) };
const original = (format: "docx" | "xlsx" | "pptx" = "xlsx") => makePackage({ format, parts: [{ ...picture, path: `${{ docx: "word", xlsx: "xl", pptx: "ppt" }[format]}/media/pic.png` }] });
const edited = (format: "docx" | "xlsx" | "pptx" = "xlsx", keep = true) => makePackage({ format, parts: keep ? [{ ...picture, path: `${{ docx: "word", xlsx: "xl", pptx: "ppt" }[format]}/media/pic.png` }] : [], loose: [{ path: "custom/edit.txt", data: "an edit" }] });

function fakeFiles(initial: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store, () => false);
  return {
    store,
    write: async (path: string, data: string | Uint8Array) => { store.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data.slice()); },
    // Every save is a pieced write (the plugin's writeDocument).
    writeBegin: async (path: string) => pieced.writeBegin(path),
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
    stat: async (path: string): Promise<FileStat | null> => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
  };
}

/** The downloads of a computer where the program (`<app>-cli-linux-x64`) is, or isn't, there yet. */
function fakeDownloads(app: AppId, ready = false) {
  const calls: string[] = [];
  const name = `${app}-cli-linux-x64`;
  let state: DownloadStatus["state"] = ready ? "ready" : "absent";
  return {
    calls,
    list: async () => [`${app}`, name],
    status: async (): Promise<DownloadStatus> => ({ state, size: 1 }),
    fetch: async (n: string) => { calls.push(`fetch ${n}`); state = "ready"; return { base: "/x/" }; },
    program: async (n: string, path: string) => { calls.push(`program ${n} ${path}`); return { path: `/downloads/${n}/${path}`, dir: `/downloads/${n}` }; },
  };
}

/** A stand-in program: `run` keeps the copy's content and adds an edit (or drops the picture), `convert` writes the format asked for. */
function runner(o: { dropPicture?: boolean } = {}) {
  const ran: { program: string; args: string[] }[] = [];
  const run: Runner = async (program, args, cwd) => {
    ran.push({ program, args });
    const file = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args[0] === "run") {
      const inFlag = args.includes("--file") ? "--file" : "--in";
      const outFlag = args.includes("--save") ? "--save" : "--out";
      const fmt = file(inFlag).split(".").pop() as "docx" | "xlsx" | "pptx";
      writeFileSync(join(cwd, file(outFlag)), await edited(fmt, o.dropPicture !== true));
      return { code: 0, stdout: '{"ok":true}\n', stderr: "" };
    }
    if (args[0] === "convert") {
      writeFileSync(join(cwd, args[2]!), args[2]!.endsWith(".pdf") ? new TextEncoder().encode("%PDF-1.7 fake") : new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "commands") return { code: 0, stdout: "cell.set  set a cell\nhome.bold  bold\n", stderr: "" };
    return { code: 0, stdout: `info of ${args.at(-1)}`, stderr: "" };
  };
  return { ran, run };
}

function setup(app: AppId, o: { ready?: boolean; answer?: boolean; files?: Record<string, Uint8Array>; dropPicture?: boolean; frames?: Frames } = {}) {
  const files = fakeFiles(o.files ?? {});
  const downloads = fakeDownloads(app, o.ready === true);
  const cards: string[] = [];
  const r = runner({ dropPicture: o.dropPicture });
  const guards = new SaveGuards();
  const headless = new Headless({ files, guards, downloads, confirm: async (t) => { cards.push(t); return o.answer !== false; }, run: r.run, tmpRoot: temp(), platform: "linux" });
  const frames = o.frames ?? new Frames();
  const d: ToolDeps = { frames, files, guards, checkWaitMs: 0, downloads: { status: async () => ({ state: "absent", size: 1 }) }, headless };
  return { d, files, downloads, cards, ran: r.ran, headless, frames };
}

const state = (app: AppId, patch: Partial<PanelState> = {}): PanelState => ({ app, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, ...patch });
async function panel(frames: Frames, app: AppId, s: Partial<PanelState>) {
  const pair = await channelPair("office", { app });
  frames.add(pair.host, pair.host.meta);
  const asked: unknown[] = [];
  pair.ui.on(async (msg, _b, reply) => { asked.push(msg); await reply?.({ result: { echoed: msg } }); });
  await pair.ui.request({ op: "state", state: state(app, s) });
  return { asked, ui: pair.ui as Channel };
}

describe("with Sheets closed, the program does the work (row a)", () => {
  test("OfficeOpen, OfficeExecute, OfficeSave on Budget.xlsx: the file changes on disk, the program is the gridcraft one, no panel is asked", async () => {
    const before = await original();
    const s = setup("gridcraft", { files: { "home/Budget.xlsx": before } });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/Budget.xlsx" }))).toContain("Opened Budget.xlsx with GridCraft's command-line program");
    expect(textOf(await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A1", input: "hi" } }))).toContain('{"ok":true}');
    // Nothing is written until the save.
    expect(s.files.store.get("home/Budget.xlsx")).toEqual(before);
    const saved = await runTool(s.d, "OfficeSave", { app: "sheets" });
    expect(saved.isError).toBeUndefined();
    expect(textOf(saved)).toContain("Saved Budget.xlsx");
    expect(s.files.store.get("home/Budget.xlsx")).not.toEqual(before);
    expect(s.ran.map((r) => r.args[0])).toEqual(["run"]);
    expect(s.ran[0]!.program).toBe("/downloads/gridcraft-cli-linux-x64/bin/gridcraft-cli");
    expect(s.ran[0]!.args).toEqual(["run", "--in", "doc.xlsx", "--cmd", 'cell.set={"cell":"A1","input":"hi"}', "--out", "next.xlsx"]);
    // Never the MCP server.
    expect(s.ran.some((r) => r.args.includes("mcp"))).toBe(false);
  });

  test("OfficeExecute with a path opens the file itself; OfficeInspect and OfficeCommands run the program too", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    expect(textOf(await runTool(s.d, "OfficeCommands", { app: "sheets", search: "bold" }))).toContain("home.bold");
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    expect(textOf(await runTool(s.d, "OfficeInspect", { app: "sheets" }))).toBe("info of doc.xlsx");
    expect(s.ran[0]!.args).toEqual(["commands"]);
    expect(s.ran[1]!.args).toEqual(["run", "--in", "doc.xlsx", "--cmd", "home.bold", "--out", "next.xlsx"]);
    expect(s.ran[2]!.args).toEqual(["info", "--json", "doc.xlsx"]);
  });

  test("a save that would lose content the original had is refused by the guard, and the file stays as it was", async () => {
    const before = await original();
    const s = setup("gridcraft", { ready: true, dropPicture: true, files: { "home/B.xlsx": before } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", path: "home/B.xlsx" });
    const r = await runTool(s.d, "OfficeSave", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Not saved:");
    expect(textOf(r)).toContain("pictures");
    expect(s.files.store.get("home/B.xlsx")).toEqual(before);
  });

  test("the screenshot and the editor's own request need the panel showing, and say so", async () => {
    const s = setup("gridcraft", { ready: true });
    for (const [tool, args] of [["OfficeScreenshot", { app: "sheets" }], ["OfficeRequest", { app: "sheets", method: "cell.get" }], ["OfficeInspect", { app: "sheets", what: "ui" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("panel showing");
    }
    expect(s.ran).toEqual([]);
  });
});

describe("the program is asked for on first use (row b)", () => {
  test("the card names the program and its size; a yes downloads it, then the program runs; a second use asks nothing", async () => {
    const s = setup("gridcraft", { files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(s.cards.length).toBe(1);
    expect(s.cards[0]).toContain("GridCraft's command-line program, 64 MB");
    expect(s.cards[0]).toContain("github.com");
    expect(s.downloads.calls[0]).toBe("fetch gridcraft-cli-linux-x64");
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold" });
    expect(s.cards.length).toBe(1);
  });

  test("a no refuses plainly, downloads nothing, runs nothing; a later call asks again (the person may have changed their mind)", async () => {
    const s = setup("gridcraft", { answer: false, files: { "home/B.xlsx": await original() } });
    const r = await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("you said no to GridCraft's command-line program. Nothing was downloaded.");
    const again = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    expect(textOf(again)).toContain("Nothing was downloaded");
    expect(s.cards.length).toBe(2);
    expect(s.downloads.calls).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("the card's sizes are the manifest's, for every program on every platform", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { downloads: Record<string, { size: number }> };
    for (const [name, size] of Object.entries(CLI_SIZES)) expect(m.downloads[name]?.size).toBe(size);
    expect(Object.keys(m.downloads).filter((n) => n.includes("-cli-")).sort()).toEqual(Object.keys(CLI_SIZES).sort());
  });

  test("where each program is in its download, by platform", () => {
    expect(programPath("wordcraft", "linux")).toBe("bin/wordcraft-cli");
    expect(programPath("wordcraft", "darwin")).toBe("wordcraft-cli");
    expect(programPath("wordcraft", "win32")).toBe("wordcraft-cli.exe");
  });
});

describe("a read-only call never raises the card (row b)", () => {
  test("OfficeCommands and OfficeInspect with no panel and no program say it isn't downloaded yet: no card, no download, no run", async () => {
    const s = setup("gridcraft", { files: { "home/B.xlsx": await original() } });
    const cmds = await runTool(s.d, "OfficeCommands", { app: "sheets" });
    expect(cmds.isError).toBe(true);
    expect(textOf(cmds)).toBe("GridCraft's command-line program isn't downloaded yet; it is asked for at the first OfficeOpen or OfficeExecute without the Sheets panel.");
    const withFile = await runTool(s.d, "OfficeCommands", { app: "sheets", path: "home/B.xlsx" });
    expect(textOf(withFile)).toContain("isn't downloaded yet");
    const insp = await runTool(s.d, "OfficeInspect", { app: "sheets", path: "home/B.xlsx" });
    expect(textOf(insp)).toContain("isn't downloaded yet");
    expect((await runTool(s.d, "OfficeStatus", {})).isError).toBeUndefined();
    expect(s.cards).toEqual([]);
    expect(s.downloads.calls).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("with the program on disk, OfficeCommands lists its commands without a card", async () => {
    const s = setup("gridcraft", { ready: true });
    expect(textOf(await runTool(s.d, "OfficeCommands", { app: "sheets" }))).toContain("cell.set");
    expect(s.cards).toEqual([]);
  });
});

describe("routing: the panel when it shows, the program when it doesn't, never two editors on one file (row c)", () => {
  test("a showing panel gets the call, as before; the program isn't run", async () => {
    const frames = new Frames();
    const p = await panel(frames, "gridcraft", { target: "home/B.xlsx" });
    const s = setup("gridcraft", { ready: true, frames });
    const r = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold" });
    expect(r.isError).toBeUndefined();
    expect(p.asked.length).toBe(1);
    expect(s.ran).toEqual([]);
  });

  test("the same file open in a panel that isn't showing is refused with the sentence; nothing is asked, downloaded or run", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { hidden: true, target: "home/Budget.xlsx", name: "Budget.xlsx" });
    const s = setup("gridcraft", { frames, files: { "home/Budget.xlsx": await original() } });
    for (const [tool, args] of [["OfficeOpen", { path: "home/Budget.xlsx" }], ["OfficeExecute", { app: "sheets", command: "home.bold", path: "home/Budget.xlsx" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(`Budget.xlsx is open in the Sheets panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (its "Sheets" button in the session's bar) or close the file there.`);
    }
    expect(s.cards).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("another file with the panel not showing goes to the program", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { hidden: true, target: "home/Other.xlsx" });
    const s = setup("gridcraft", { ready: true, frames, files: { "home/Budget.xlsx": await original() } });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/Budget.xlsx" }))).toContain("Opened Budget.xlsx");
  });

  test("a panel that shows later opens the file as the program's saved it: unsaved program changes block that open", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    const pair = await channelPair("office", { app: "gridcraft" });
    s.frames.add(pair.host, pair.host.meta);
    pair.ui.on(async (_m, _b, reply) => { await reply?.({ opened: true }); });
    await pair.ui.request({ op: "state", state: state("gridcraft") });
    const r = await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("changes made without the panel");
  });
});

describe("Word and Deck (row d)", () => {
  test("Documents: a .docx exported to .pdf by the program; the .docx itself is left alone", async () => {
    const before = await original("docx");
    const s = setup("wordcraft", { ready: true, files: { "home/R.docx": before } });
    await runTool(s.d, "OfficeOpen", { path: "home/R.docx" });
    const r = await runTool(s.d, "OfficeSave", { app: "documents", path: "home/R.pdf" });
    expect(textOf(r)).toContain("Saved R.pdf");
    expect(new TextDecoder().decode(s.files.store.get("home/R.pdf")!.slice(0, 5))).toBe("%PDF-");
    expect(s.files.store.get("home/R.docx")).toEqual(before);
    expect(s.ran.at(-1)!.args.slice(0, 2)).toEqual(["convert", "doc.docx"]);
  });

  test("Documents: run takes --file and --save", async () => {
    const s = setup("wordcraft", { ready: true, files: { "home/R.docx": await original("docx") } });
    await runTool(s.d, "OfficeExecute", { app: "documents", command: "edit.pasteText", params: { text: "Hello" }, path: "home/R.docx" });
    expect(s.ran[0]!.args).toEqual(["run", "--file", "doc.docx", "--cmd", 'edit.pasteText={"text":"Hello"}', "--save", "next.docx"]);
    expect((await runTool(s.d, "OfficeSave", { app: "documents" })).isError).toBeUndefined();
  });

  test("Slides: a slide added and saved to the .pptx", async () => {
    const before = await original("pptx");
    const s = setup("deckcraft", { ready: true, files: { "home/D.pptx": before } });
    await runTool(s.d, "OfficeExecute", { app: "slides", command: "slide.new", params: { layout: "titleOnly", title: "Hello" }, path: "home/D.pptx" });
    expect(s.ran[0]!.args).toEqual(["run", "--in", "doc.pptx", "--cmd", 'slide.new={"layout":"titleOnly","title":"Hello"}', "--save", "next.pptx"]);
    expect(textOf(await runTool(s.d, "OfficeSave", { app: "slides" }))).toContain("Saved D.pptx");
    expect(s.files.store.get("home/D.pptx")).not.toEqual(before);
  });
});

describe("OfficeStatus", () => {
  test("says where each program stands and the copy that is open without a panel", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    const st = JSON.parse(textOf(await runTool(s.d, "OfficeStatus", {}))) as { withoutPanel: Record<string, unknown> };
    expect(st.withoutPanel.sheets).toEqual({ program: "ready", file: "home/B.xlsx", unsaved: true });
  });
});

describe("the process the program runs in", () => {
  test("it is given a folder of its own and no display; its output and exit code come back", async () => {
    const dir = temp();
    const script = join(dir, "prog.sh");
    writeFileSync(script, '#!/bin/sh\necho "display=${DISPLAY:-none} wayland=${WAYLAND_DISPLAY:-none} home=$HOME cwd=$(pwd) args=$*"\nexit 3\n');
    chmodSync(script, 0o755);
    const old = { d: process.env.DISPLAY, w: process.env.WAYLAND_DISPLAY };
    process.env.DISPLAY = ":0"; process.env.WAYLAND_DISPLAY = "wayland-0";
    try {
      const r = await spawnProgram(script, ["a", "b"], dir, 10_000);
      expect(r.code).toBe(3);
      expect(r.stdout.trim()).toBe(`display=none wayland=none home=${dir} cwd=${dir} args=a b`);
    } finally {
      if (old.d === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = old.d;
      if (old.w === undefined) delete process.env.WAYLAND_DISPLAY; else process.env.WAYLAND_DISPLAY = old.w;
    }
  }, 20_000);
});
