// The Photo tools (host/photo.ts): PhotoCraft's command-line program, which comes with MOSS, does the work on a copy, the file
// written back only where it may be, and a file a panel holds never touched. The program is a stand-in that edits the copy the way a real one would; one test starts a real process.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { FileStat } from "@waifucave/moss-plugin-sdk";
import { OUTPUT_CAP, Photo, type Held, looksLike, spawnWith, type RunResult, type Runner } from "../host/photo";
import { runTool, type ToolDeps, type ToolResult } from "../host/tools";
import { Frames } from "../host/frames";

const temps: string[] = [];
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "creative-photo-test-"))); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
/** A real PNG header with a body: what a PNG file begins with. */
const png = (fill: number): Uint8Array => { const b = new Uint8Array(64).fill(fill); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
const jpg = (): Uint8Array => { const b = new Uint8Array(64); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const psd = (): Uint8Array => { const b = new Uint8Array(64); b.set([0x38, 0x42, 0x50, 0x53]); return b; };

function fakeFiles(initial: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store, () => false);
  return {
    store,
    writeBegin: async (path: string) => pieced.writeBegin(path), writePiece: pieced.writePiece, writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
    stat: async (path: string): Promise<FileStat | null> => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
  };
}

/** Where MOSS ships the program, as the engine answers it; `missing`: a MOSS without it. */
function shipped(missing = false) {
  const asked: string[] = [];
  return {
    asked,
    program: async (folder: string, name: string) => {
      asked.push(`${folder}/${name}`);
      if (missing) throw new Error(`${folder}/${name} isn't a file MOSS's build staged, so it doesn't run`);
      return { path: `/moss/${folder.slice("staged:".length)}/${name}` };
    },
  };
}

/** A stand-in program: `run` inverts the copy's bytes after the header; `convert` writes the format asked for; `info` and `commands` answer. */
function runner(o: { fail?: RunResult } = {}) {
  const ran: { program: string; args: string[] }[] = [];
  const run: Runner = async (program, args, cwd) => {
    ran.push({ program, args });
    const arg = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args[0] === "run") {
      if (o.fail !== undefined) { writeFileSync(join(cwd, arg("--out")), new Uint8Array([1])); return o.fail; }
      const src = new Uint8Array(readFileSync(join(cwd, args[1]!)));
      for (let i = 8; i < src.length; i++) src[i] = 255 - src[i]!;
      writeFileSync(join(cwd, arg("--out")), src);
      return { code: 0, stdout: `{"command":"${arg("--cmd")}","result":null}\n`, stderr: "" };
    }
    if (args[0] === "convert") {
      const to = args[2]!;
      writeFileSync(join(cwd, to), to.endsWith(".jpg") ? jpg() : to.endsWith(".png") ? png(7) : psd());
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "commands") return { code: 0, stdout: "image.adjustments.invert  Invert  Image\nfile.new  New…  File\n", stderr: "" };
    return { code: 0, stdout: `{"width":8,"height":8,"layers":1}`, stderr: "" };
  };
  return { ran, run };
}

function setup(o: { missing?: boolean; files?: Record<string, Uint8Array>; run?: Runner; tmpRoot?: string; timeoutMs?: number; held?: Held[] } = {}) {
  const files = fakeFiles(o.files ?? {});
  const moss = shipped(o.missing);
  const r = runner();
  const photo = new Photo({ files, program: moss.program, run: o.run ?? r.run, tmpRoot: o.tmpRoot ?? temp(), ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), ...(o.held !== undefined ? { held: () => o.held! } : {}) });
  const d: ToolDeps = { frames: new Frames(), files, downloads: { status: async () => { throw new Error("no download is asked about"); } }, photo };
  return { d, files, asked: moss.asked, ran: r.ran, photo };
}

describe("with no panel, the program edits a picture (row a)", () => {
  test("PhotoOpen, PhotoExecute invert, PhotoSave: the picture stays as it is and a .psd is written beside it; the program is the photocraft one; never mcp", async () => {
    const before = png(10);
    const s = setup({ files: { "home/p.png": before } });
    expect(textOf(await runTool(s.d, "PhotoOpen", { path: "home/p.png" }))).toContain("Opened p.png with PhotoCraft's command-line program (no panel;");
    expect(textOf(await runTool(s.d, "PhotoExecute", { command: "image.adjustments.invert" }))).toContain('"command":"image.adjustments.invert"');
    expect(s.files.store.get("home/p.png")).toEqual(before);
    expect(textOf(await runTool(s.d, "PhotoSave", {}))).toBe("Saved p.psd (64 bytes) at home/p.psd. p.png stays as it is; the document is p.psd from now on.");
    expect(s.files.store.get("home/p.png")).toEqual(before);
    expect(looksLike("psd", s.files.store.get("home/p.psd")!)).toBe(true);
    expect(s.ran.at(-1)!.args).toEqual(["convert", "doc.pcraft", "copy-1.psd"]);
    expect(s.ran[0]!.program).toBe("/moss/editors/photocraft-cli/photocraft-cli");
    expect(s.ran[0]!.args).toEqual(["run", "doc.png", "--cmd", "image.adjustments.invert", "--out", "next.pcraft"]);
    expect(s.ran.some((r) => r.args.includes("mcp"))).toBe(false);
  });

  test("params go as --params JSON; PhotoExecute with a path opens the file itself", async () => {
    const s = setup({ files: { "home/p.png": png(1) } });
    await runTool(s.d, "PhotoExecute", { command: "image.adjustments.brightness", params: { amount: 20 }, path: "home/p.png" });
    expect(s.ran[0]!.args).toEqual(["run", "doc.png", "--cmd", "image.adjustments.brightness", "--params", '{"amount":20}', "--out", "next.pcraft"]);
  });

  test("`layer` is selected in the same run before the command, and the answer is the command's own", async () => {
    const ran: string[][] = [];
    const run: Runner = async (_program, args, cwd) => {
      ran.push(args);
      writeFileSync(join(cwd, args[args.indexOf("--out") + 1]!), png(1));
      const cmds = args.flatMap((a, i) => (a === "--cmd" ? [args[i + 1]!] : []));
      return { code: 0, stdout: cmds.map((c) => `{"command":"${c}","result":null}\n`).join(""), stderr: "" };
    };
    const s = setup({ run, files: { "home/p.psd": psd() } });
    const by = textOf(await runTool(s.d, "PhotoExecute", { command: "paint.stroke", params: { size: 6 }, layer: "Sky", path: "home/p.psd" }));
    expect(ran[0]).toEqual(["run", "doc.psd", "--cmd", "layer.select", "--params", '{"layer":"Sky"}', "--cmd", "paint.stroke", "--params", '{"size":6}', "--out", "next.psd"]);
    expect(by).toContain('"command":"paint.stroke"');
    expect(by).not.toContain("layer.select");
    await runTool(s.d, "PhotoExecute", { command: "image.adjustments.invert", layer: 3 });
    expect(ran[1]).toEqual(["run", "doc.psd", "--cmd", "layer.select", "--params", '{"layer":3}', "--cmd", "image.adjustments.invert", "--out", "next.psd"]);
  });

  test("a layer that isn't there is refused with the names of those that are, and nothing changes", async () => {
    const run: Runner = async (_program, args) => args[0] === "info"
      ? { code: 0, stdout: JSON.stringify({ layers: [{ id: 5, name: "Ink" }, { id: 4, name: "Trees", children: [{ id: 3, name: "Oak" }] }, { id: 2, name: "Background" }] }), stderr: "" }
      : { code: 1, stdout: "", stderr: "error: `layer.select`: no layer 9\n" };
    const s = setup({ run, files: { "home/p.png": png(1) } });
    const r = await runTool(s.d, "PhotoExecute", { command: "paint.stroke", layer: 9, path: "home/p.png" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('p.png has no layer 9, so nothing was changed. Its layers, top first: 5 "Ink", 4 "Trees", 3 "Oak", 2 "Background".');
    expect(textOf(await runTool(s.d, "PhotoStatus", {}))).toContain('"unsaved": false');
    expect((await runTool(s.d, "PhotoExecute", { command: "paint.stroke", layer: { name: "Ink" } })).isError).toBe(true);
  });
});

describe("the program comes with MOSS (row b)", () => {
  test("it is used where MOSS ships it, and is asked for once; the read-only tools use it too", async () => {
    const s = setup({ files: { "home/p.png": png(1) } });
    await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    await runTool(s.d, "PhotoExecute", { command: "image.adjustments.invert" });
    expect(textOf(await runTool(s.d, "PhotoCommands", { search: "invert" }))).toContain("image.adjustments.invert");
    expect(textOf(await runTool(s.d, "PhotoInspect", { path: "home/p.png" }))).toContain('"layers":1');
    expect(s.asked).toEqual(["staged:editors/photocraft-cli/photocraft-cli"]);
    expect((JSON.parse(textOf(await runTool(s.d, "PhotoStatus", {}))) as { program: string }).program).toBe("comes with MOSS");
  });

  test("a MOSS without the program says it is damaged and to install it again, for each tool; nothing runs", async () => {
    const s = setup({ missing: true, files: { "home/p.png": png(1) } });
    const said = "This MOSS is damaged: the program it edits pictures with is missing or was changed. Nothing was done. Tell the person to install MOSS again. Photo still works with its panel showing.";
    for (const [tool, args] of [["PhotoOpen", { path: "home/p.png" }], ["PhotoExecute", { command: "image.adjustments.invert", path: "home/p.png" }], ["PhotoCommands", {}], ["PhotoInspect", { path: "home/p.png" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError, tool).toBe(true);
      expect(textOf(r), tool).toBe(said);
    }
    expect(s.ran).toEqual([]);
    expect((JSON.parse(textOf(await runTool(s.d, "PhotoStatus", {}))) as { program: string }).program).toBe(said);
  });

  test("a path that isn't a file or a format PhotoCraft doesn't open is refused before the program is looked for", async () => {
    const s = setup({});
    expect(textOf(await runTool(s.d, "PhotoOpen", { path: "home/none.png" }))).toContain("doesn't exist");
    expect(textOf(await runTool(s.d, "PhotoOpen", { path: "home/a.docx" }))).toContain("doesn't open .docx files");
    expect(s.asked).toEqual([]);
  });
});

describe("saves (row c)", () => {
  test("a copy in another format is made by convert, magic-checked: PNG to JPG", async () => {
    const before = png(3);
    const s = setup({ files: { "home/p.png": before } });
    await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    const r = await runTool(s.d, "PhotoSave", { path: "home/p.jpg" });
    expect(textOf(r)).toContain("Saved p.jpg");
    const out = s.files.store.get("home/p.jpg")!;
    expect(Array.from(out.subarray(0, 3))).toEqual([0xff, 0xd8, 0xff]);
    expect(s.files.store.get("home/p.png")).toEqual(before);
    expect(s.ran.at(-1)!.args).toEqual(["convert", "doc.png", "copy-1.jpg"]);
    // A copy in a format the program doesn't make is refused.
    const bad = await runTool(s.d, "PhotoSave", { path: "home/p.docx" });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("can make copies as");
  });

  test("a file the program makes in the wrong format is never written", async () => {
    const s = setup({ files: { "home/p.png": png(3) }, run: async (_p, args, cwd) => { if (args[0] === "convert") writeFileSync(join(cwd, args[2]!), png(1)); return { code: 0, stdout: "", stderr: "" }; } });
    await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    const r = await runTool(s.d, "PhotoSave", { path: "home/p.jpg" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("isn't a .jpg file, so nothing was written");
    expect(s.files.store.has("home/p.jpg")).toBe(false);
  });

  test("a program that ends well and leaves no file is said, and nothing is changed or written", async () => {
    const s = setup({ files: { "home/p.png": png(3) }, run: async () => ({ code: 0, stdout: "Done", stderr: "" }) });
    await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    for (const [tool, args] of [["PhotoExecute", { command: "image.adjustments.invert" }], ["PhotoSave", { path: "home/p.jpg" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect([r.isError, textOf(r)]).toEqual([true, expect.stringContaining("ended without leaving a file, so nothing was changed")]);
    }
    expect([...s.files.store.keys()]).toEqual(["home/p.png"]);
  });

  test("a .psd is saved over itself as a .psd; the magic bytes are told", async () => {
    const s = setup({ files: { "home/l.psd": psd() } });
    await runTool(s.d, "PhotoOpen", { path: "home/l.psd" });
    await runTool(s.d, "PhotoExecute", { command: "image.adjustments.invert" });
    expect(textOf(await runTool(s.d, "PhotoSave", {}))).toContain("Saved l.psd");
    expect(looksLike("png", png(1))).toBe(true);
    expect(looksLike("jpg", png(1))).toBe(false);
    expect(looksLike("webp", new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(looksLike("tiff", new Uint8Array([0x49, 0x49, 0x2a, 0, 1, 2, 3, 4]))).toBe(true);
  });
});

describe("a run that fails, times out or prints too much changes nothing", () => {
  const cases: [string, RunResult][] = [
    ["a non-zero exit", { code: 2, stdout: "", stderr: "no such command" }],
    ["a timeout", { code: 143, stdout: "", stderr: "", timedOut: true }],
    ["output over the cap", { code: 0, stdout: "x", stderr: "", overCap: true }],
  ];
  for (const [what, result] of cases) {
    test(`${what}: the answer says why; the file on disk and the copy are as they were`, async () => {
      const before = png(5);
      const r = runner({ fail: result });
      const s = setup({ files: { "home/p.png": before }, run: r.run, timeoutMs: 7_000 });
      await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
      const out = await runTool(s.d, "PhotoExecute", { command: "image.adjustments.invert" });
      expect(out.isError).toBe(true);
      const said = textOf(out);
      if (what === "a timeout") expect(said).toContain("timed out after 7 s");
      else if (what === "output over the cap") expect(said).toContain(`printed more than ${Math.round(OUTPUT_CAP / 1024 / 1024)} MB`);
      else expect(said).toContain("failed (exit 2): no such command");
      expect(s.files.store.get("home/p.png")).toEqual(before);
      expect((JSON.parse(textOf(await runTool(s.d, "PhotoStatus", {}))) as { unsaved: boolean }).unsaved).toBe(false);
    });
  }

  test("PhotoCommands called first makes its folder", async () => {
    const s = setup({ tmpRoot: join(temp(), "not", "made", "yet") });
    expect(textOf(await runTool(s.d, "PhotoCommands", {}))).toContain("image.adjustments.invert");
  });
});

describe("never two writers (row d)", () => {
  test("a file a panel holds, or that waits for one, is refused: open, and save over it", async () => {
    const s = setup({ files: { "home/p.png": png(1), "home/q.png": png(2) }, held: [{ path: "home/p.png", where: "the Photo panel of session s2" }] });
    const r = await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("p.png is open in the Photo panel of session s2, so the command-line program won't touch it (two editors on one file). Work on it there with the Creative tools, or ask the person to close it.");
    await runTool(s.d, "PhotoOpen", { path: "home/q.png" });
    const copy = await runTool(s.d, "PhotoSave", { path: "home/P.png" });
    expect(copy.isError).toBe(true);
    expect(s.ran).toEqual([]);
  });
});

describe("the process the program runs in", () => {
  const unix = process.platform === "win32" ? test.skip : test;
  const script = (body: string) => {
    const dir = temp();
    const file = join(dir, "prog.sh");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return { dir, file };
  };
  unix("a program past its time limit is stopped and says so, even when it ignores the polite stop", async () => {
    const { dir, file } = script("trap '' TERM\nwhile true; do sleep 1; done");
    const t0 = Date.now();
    const r = await spawnWith({ grace: 300 })(file, [], dir, 400);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8_000);
  }, 20_000);
  unix("a program that prints past the cap is stopped", async () => {
    const { dir, file } = script("exec yes aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const r = await spawnWith({ cap: 64 * 1024, grace: 300 })(file, [], dir, 20_000);
    expect(r.overCap).toBe(true);
    expect(r.stdout.length).toBeLessThanOrEqual(64 * 1024);
  }, 30_000);
  unix("it is given a folder of its own and no display", async () => {
    const { dir, file } = script('echo "display=${DISPLAY:-none} home=$HOME"');
    const old = process.env.DISPLAY;
    process.env.DISPLAY = ":0";
    try {
      const r = await spawnWith()(file, [], dir, 10_000);
      expect(r.stdout.trim()).toBe(`display=none home=${dir}`);
    } finally {
      if (old === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = old;
    }
  }, 20_000);
});

describe("no copy is left behind", () => {
  test("a copy is let go with the host (stop), and a write that throws leaves no folder", async () => {
    const root = temp();
    const s = setup({ tmpRoot: root, files: { "home/p.png": png(1) } });
    await runTool(s.d, "PhotoOpen", { path: "home/p.png" });
    expect(readdirSync(root).filter((n) => n.startsWith("photo-"))).toHaveLength(1);
    s.photo.forgetAll();
    expect(readdirSync(root).filter((n) => n.startsWith("photo-"))).toEqual([]);
    // The write of the copy fails: the made folder is removed and the failure is the answer.
    const files = fakeFiles({ "home/p.png": png(1) });
    const photo = new Photo({ files, program: shipped().program, run: runner().run, tmpRoot: root, writeFile: () => { throw new Error("disk full"); } });
    const r = await runTool({ frames: new Frames(), files, downloads: { status: async () => ({ state: "absent", size: 1 }) }, photo }, "PhotoOpen", { path: "home/p.png" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("disk full");
    expect(readdirSync(root).filter((n) => n.startsWith("photo-"))).toEqual([]);
  });
});

test("two edits of one picture at once both stay, and one that fails doesn't hold up the next", async () => {
  const slow: Runner = async (_program, args, cwd) => {
    const command = args[args.indexOf("--cmd") + 1]!;
    const had = readFileSync(join(cwd, args[1]!), "latin1");
    await Bun.sleep(command === "layer.first" ? 40 : 5);
    if (command === "layer.bad") return { code: 1, stdout: "", stderr: "no such layer" };
    writeFileSync(join(cwd, args[args.indexOf("--out") + 1]!), `${had}|${command}`, "latin1");
    return { code: 0, stdout: "", stderr: "" };
  };
  const s = setup({ files: { "home/p.psd": psd() }, run: slow });
  await s.photo.open("home/p.psd", false);
  const done = await Promise.allSettled(["layer.first", "layer.bad", "layer.second"].map((c) => s.photo.execute(c, undefined, undefined)));
  expect(done.map((d) => d.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  const copy = s.photo.copyOf("photo") ?? s.photo.copyOf("photocraft")!;
  expect(readFileSync(join(copy.dir, copy.file), "latin1").split("|").slice(1)).toEqual(["layer.first", "layer.second"]);
});
