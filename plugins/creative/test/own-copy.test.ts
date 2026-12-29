// Whose document a bot's call works on, and which file it may write: a session's own copies, the panel it hasn't got, a file that is
// already there, a file somebody else changed since. The real panel, frames, tools and Photo class over fake editors (world.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Runner } from "../host/photo";
import { live, contentOf as textIn, pdfFile, photoFile, svgFile, textOf, world, type FakePdf } from "./world";

const temps: string[] = [];
afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** What a file holds, without the bytes its format begins with. */
const contentOf = (b: Uint8Array): string => textIn(b).replaceAll(/\ufffdPNG\r\n\x1a\n|8BPS\0\x01/g, "");
const ext = (name: string) => name.slice(name.lastIndexOf(".") + 1);
/** The command-line program as far as a picture's words go: a command adds its last word, a convert keeps them in the other format. */
const program: Runner = async (_p, args, cwd) => {
  const of = (name: string) => contentOf(new Uint8Array(readFileSync(join(cwd, name))));
  const arg = (flag: string) => args[args.indexOf(flag) + 1]!;
  if (args[0] === "run") writeFileSync(join(cwd, arg("--out")), photoFile(ext(args[1]!), `${of(args[1]!)} ${arg("--cmd")}`));
  if (args[0] === "convert") writeFileSync(join(cwd, args[2]!), photoFile(ext(args[2]!), of(args[1]!)));
  if (args[0] === "commands") return { code: 0, stdout: Array.from({ length: 1200 }, (_, i) => `command.${i}  Title ${i}`).join("\n"), stderr: "" };
  return { code: 0, stdout: args[0] === "info" ? JSON.stringify({ text: of(args[1]!) }) : "", stderr: "" };
};
const png = (text: string) => photoFile("png", text), psd = (text: string) => photoFile("psd", text);
const photos = (files: Record<string, Uint8Array>) => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "creative-own-copy-"));
  temps.push(tmpRoot);
  return world("photocraft", files, { program, tmpRoot });
};
const A = "home/S/A.png", B = "home/S/B.png";

describe("the Photo tools: a copy belongs to one session and one picture", () => {
  test("two sessions with a picture each: each one's command and save land in its own", async () => {
    const w = await photos({ [A]: png("a"), [B]: png("b") });
    await w.tool("PhotoOpen", { path: A }, "s8");
    expect((await w.tool("PhotoOpen", { path: B }, "s9")).error).toBe(false);
    expect((await w.tool("PhotoExecute", { command: "one" }, "s8")).text).toStartWith("In A.png (without the panel):\n");
    await w.tool("PhotoExecute", { command: "two" }, "s9");
    expect((await w.tool("PhotoSave", {}, "s8")).text).toContain("Saved A.psd");
    expect((await w.tool("PhotoSave", {}, "s9")).text).toContain("Saved B.psd");
    expect(contentOf(w.fs.store.get("home/S/A.psd")!)).toBe("a one");
    expect(contentOf(w.fs.store.get("home/S/B.psd")!)).toBe("b two");
  });

  test("a session is never told to save or drop another one's work, and its own to another picture is kept", async () => {
    const w = await photos({ [A]: png("a"), [B]: png("b") });
    await w.tool("PhotoExecute", { command: "one", path: A }, "s8");
    const same = await w.tool("PhotoOpen", { path: A }, "s9");
    expect(same.error).toBe(false);
    expect(same.text).toContain("Session s8 has unsaved changes to this file, made on a copy of its own: they aren't in it.");
    expect((await w.tool("PhotoOpen", { path: B }, "s8")).text).toContain("Your unsaved changes to A.png are kept: PhotoSave with that file's path writes them.");
    expect((await w.tool("PhotoInspect", { path: A }, "s8")).text).toContain('"a one"');
    expect(JSON.parse((await w.tool("PhotoStatus", {}, "s9")).text)).toMatchObject({ file: A, unsaved: false, unsavedInOtherSessions: [{ session: "s8", file: A }] });
  });

  test("a path means that picture, also after another one was used", async () => {
    const w = await photos({ [A]: psd("a"), "home/S/L.psd": psd("l") });
    await w.tool("PhotoOpen", { path: "home/S/L.psd" }, "s8");
    await w.tool("PhotoExecute", { command: "one" }, "s8");
    await w.tool("PhotoOpen", { path: B.replace("B.png", "L.psd"), discard: true }, "s9");
    await w.tool("PhotoExecute", { command: "x", path: "home/S/L.psd" }, "s8");
    expect((await w.tool("PhotoSave", { path: "home/S/L.psd" }, "s8")).text).toContain("Saved L.psd");
    expect(contentOf(w.fs.store.get("home/S/L.psd")!)).toBe("l one x");
  });
});

describe("the Photo tools: commands build on one another", () => {
  /** A program whose documents hold layers, one a line: a picture format holds them as one, a layered format as they are. */
  const layers = (ran: string[][]): Runner => async (_p, args, cwd) => {
    ran.push(args);
    const out = args[0] === "run" ? args[args.indexOf("--out") + 1]! : args[2]!;
    const held = [...contentOf(new Uint8Array(readFileSync(join(cwd, args[1]!)))).split("\n"), ...(args[0] === "run" ? [args[args.indexOf("--cmd") + 1]!] : [])];
    writeFileSync(join(cwd, out), photoFile(ext(out), held.join(["psd", "pcraft"].includes(ext(out)) ? "\n" : "+")));
    return { code: 0, stdout: "", stderr: "" };
  };
  for (const kind of ["png", "jpg"]) {
    test(`two commands on a .${kind}: the .psd holds the layers of both, an export is one flat picture, and no step in between is a .${kind}`, async () => {
      const path = `home/S/C.${kind}`, ran: string[][] = [], tmpRoot = mkdtempSync(join(tmpdir(), "creative-own-copy-"));
      temps.push(tmpRoot);
      const w = await world("photocraft", { [path]: new TextEncoder().encode("base") }, { program: layers(ran), tmpRoot });
      await w.tool("PhotoExecute", { command: "one", path }, "s8");
      await w.tool("PhotoExecute", { command: "two" }, "s8");
      expect(ran.map((a) => a.at(-1))).toEqual(["next.pcraft", "next.pcraft"]);
      expect((await w.tool("PhotoSave", { path: "home/S/Flat.png" }, "s8")).error).toBe(false);
      expect(contentOf(w.fs.store.get("home/S/Flat.png")!)).toBe("base+one+two");
      expect((await w.tool("PhotoSave", {}, "s8")).error).toBe(false);
      expect(contentOf(w.fs.store.get("home/S/C.psd")!)).toBe("base\none\ntwo");
      // The .psd is what the next command works on, layers and all.
      await w.tool("PhotoExecute", { command: "three" }, "s8");
      await w.tool("PhotoSave", {}, "s8");
      expect(contentOf(w.fs.store.get("home/S/C.psd")!)).toBe("base\none\ntwo\nthree");
    });
  }
});

describe("the Photo tools: the picture that was opened is never written over", () => {
  test("its save goes to a .psd beside it, whatever `replace` says, and later saves go over that .psd with no `replace`", async () => {
    const w = await photos({ [A]: png("a") });
    await w.tool("PhotoExecute", { command: "one", path: A }, "s8");
    const over = async () => {
      const r = await w.tool("PhotoSave", { path: A, replace: true }, "s8");
      expect(r.error).toBe(true);
      expect(r.text).toContain("A.png is the picture that was opened, and it stays as it is");
      expect(contentOf(w.fs.store.get(A)!)).toBe("a");
    };
    await over();
    expect((await w.tool("PhotoSave", {}, "s8")).text).toContain("A.png stays as it is; the document is A.psd from now on.");
    await over();
    await w.tool("PhotoExecute", { command: "two" }, "s8");
    expect((await w.tool("PhotoSave", {}, "s8")).text).toStartWith("Saved A.psd");
    expect(contentOf(w.fs.store.get("home/S/A.psd")!)).toBe("a one two");
  });

  test("a .psd of that name already there is left alone; another file only with `replace`", async () => {
    const w = await photos({ [A]: png("a"), "home/S/A.psd": psd("somebody's"), [B]: png("b") });
    await w.tool("PhotoExecute", { command: "one", path: A }, "s8");
    expect((await w.tool("PhotoSave", {}, "s8")).text).toBe("Not saved: A.psd is already there: save with a path of another name ending .psd");
    expect((await w.tool("PhotoSave", { path: B }, "s8")).text).toBe("Not saved: B.png is already there and isn't the open picture. Pass replace: true to write over it, or give another path.");
    expect([contentOf(w.fs.store.get("home/S/A.psd")!), contentOf(w.fs.store.get(B)!)]).toEqual(["somebody's", "b"]);
    expect((await w.tool("PhotoSave", { path: B, replace: true }, "s8")).text).toContain("A.png stays the open picture.");
    expect(contentOf(w.fs.store.get(B)!)).toBe("a one");
  });
});

describe("a file somebody else changed since is not written over unasked", () => {
  test("the Photo tools: another session's save to the same .psd, then another program's", async () => {
    const L = "home/S/L.psd";
    const w = await photos({ [L]: psd("l") });
    await w.tool("PhotoExecute", { command: "one", path: L }, "s8");
    await w.tool("PhotoExecute", { command: "two", path: L }, "s9");
    await w.tool("PhotoSave", {}, "s9");
    const r = await w.tool("PhotoSave", {}, "s8");
    expect(r.error).toBe(true);
    expect(r.text).toBe("Not saved: L.psd was saved by session s9 after it was opened or last saved here, and this save would undo that. PhotoOpen it with discard: true to start from the file as it is now, save at a path of its own, or pass replace: true to write over it.");
    expect(contentOf(w.fs.store.get(L)!)).toBe("l two");
    w.fs.store.set(L, psd("elsewhere"));
    expect((await w.tool("PhotoSave", {}, "s8")).text).toContain("changed on disk by something other than Creative");
    expect((await w.tool("PhotoSave", { replace: true }, "s8")).text).toContain("Saved L.psd");
  });

  for (const [app, name, make, change] of [
    ["pdfcraft", "Plan.pdf", pdfFile, { command: "view.rotate.cw" }],
    ["photocraft", "Work.psd", psd, { command: "image.adjustments.invert" }],
  ] as const) {
    test(`the panel, ${name}: a bot's save and the person's are refused, the work stays; with replace, or opened again, it is written`, async () => {
      const path = `home/S/${name}`, w = await world(app, { [path]: make("first") });
      const panel = w.app.panel;
      await w.tool("CreativeOpen", { path, app: panel }, "s1");
      await w.tool("CreativeExecute", { app: panel, ...change }, "s1");
      await w.editor.refresh();
      w.fs.store.set(path, make("elsewhere"));
      const r = await w.tool("CreativeSave", { app: panel }, "s1");
      expect(r.error).toBe(true);
      expect(r.text).toContain(`Not saved: ${name} was changed on disk by something other than Creative after it was opened or last saved here`);
      expect(await w.ctl.save()).toMatchObject({ saved: false });
      expect(w.ctl.view.note).toMatchObject({ error: true });
      expect(w.ctl.view.note!.text).toContain("changed since it was opened or last saved here");
      expect(contentOf(w.fs.store.get(path)!)).toBe("elsewhere");
      expect(w.ctl.view.dirty).toBe(true);
      expect((await w.tool("CreativeSave", { app: panel, replace: true }, "s1")).text).toStartWith(`Saved ${name}`);
      expect(contentOf(w.fs.store.get(path)!)).toStartWith("first");
      // The save after it is an ordinary one.
      await w.tool("CreativeExecute", { app: panel, ...change }, "s1");
      expect((await w.tool("CreativeSave", { app: panel }, "s1")).text).toStartWith(`Saved ${name}`);
      // Deleted or moved away: said as that, the work stays, and it isn't written back unasked.
      await w.tool("CreativeExecute", { app: panel, ...change }, "s1");
      await w.editor.refresh();
      w.fs.store.delete(path);
      expect(await w.tool("CreativeSave", { app: panel }, "s1")).toMatchObject({ error: true, text: expect.stringContaining("The file isn't there any more") });
      expect(await w.ctl.save()).toMatchObject({ saved: false });
      expect([w.ctl.view.note!.text.includes("Use Save as"), w.ctl.view.dirty, w.fs.store.has(path)]).toEqual([true, true, false]);
    });
  }

  test("a file the panel reads and writes itself is held to it too", async () => {
    const path = "home/S/Big.psd", w = await world("photocraft", { [path]: psd("first ".repeat(40)) }, { largeBytes: 100 });
    await w.tool("CreativeOpen", { path }, "s1");
    await w.tool("CreativeExecute", { app: "photo", command: "image.adjustments.invert" }, "s1");
    expect((await w.tool("CreativeSave", { app: "photo" }, "s1")).text).toStartWith("Saved Big.psd");
    await w.tool("CreativeExecute", { app: "photo", command: "image.adjustments.invert" }, "s1");
    w.fs.store.set(path, psd("elsewhere"));
    expect((await w.tool("CreativeSave", { app: "photo" }, "s1")).text).toContain("changed on disk by something other than Creative");
    expect(contentOf(w.fs.store.get(path)!)).toBe("elsewhere");
    expect((await w.tool("CreativeSave", { app: "photo", replace: true }, "s1")).error).toBe(false);
  });

  test("Vector's own .svg, which its save writes as a copy", async () => {
    const path = "home/S/Logo.svg", w = await world("vectorcraft", { [path]: svgFile("first") });
    await w.tool("CreativeOpen", { path }, "s1");
    await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 1 } }, "s1");
    w.fs.store.set(path, svgFile("elsewhere"));
    const r = await w.tool("CreativeSave", { app: "vector", path }, "s1");
    expect(r.text).toContain("Not saved: Logo.svg was changed on disk");
    expect(contentOf(w.fs.store.get(path)!)).toBe("elsewhere");
    expect((await w.tool("CreativeSave", { app: "vector", path, replace: true }, "s1")).text).toStartWith("Saved Logo.svg");
    await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 2 } }, "s1");
    expect((await w.tool("CreativeSave", { app: "vector", path }, "s1")).text).toStartWith("Saved Logo.svg");
  });

  test("a Library SVG save to its own tree path keeps an outside change and the unsaved drawing", async () => {
    const path = "home/S/Trail.svg", w = await world("vectorcraft", { [path]: svgFile("first") });
    await w.tool("CreativeOpen", { path }, "s1");
    await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 1 } }, "s1");
    await w.editor.refresh();
    w.fs.store.set(path, svgFile("elsewhere"));
    const grant = { token: path, path, name: "Trail.svg", kind: "file", access: "write" } as const;
    w.picks.save = { grants: [grant] };
    const saving = w.ctl.saveAs();
    for (let i = 0; i < 100 && !w.ctl.view.sheet; i++) await new Promise(r => setTimeout(r, 5));
    w.ctl.answerSheet(true);
    expect(await saving).toMatchObject({ saved: false });
    expect(w.ctl.view.note?.text).toContain("changed since");
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.fs.store.get(path)).toEqual(svgFile("elsewhere"));
  });

  test("Design: the person's own save key too", async () => {
    const path = "home/S/Card.figcraft", w = await world("figcraft", { [path]: new TextEncoder().encode("PK\x03\x04first") });
    await w.tool("CreativeOpen", { path }, "s1");
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 1 } }, "s1");
    w.fs.store.set(path, new TextEncoder().encode("PK\x03\x04elsewhere"));
    (w.craft as import("./world").FakeFig).pressSave();
    for (let i = 0; i < 100 && w.ctl.view.note?.error !== true; i++) await new Promise((r) => setTimeout(r, 5));
    expect(w.ctl.view.note!.text).toContain("changed since it was opened or last saved here");
    expect(textOf(w.fs.store.get(path))).toBe("PK\x03\x04elsewhere");
    expect(w.ctl.view.dirty).toBe(true);
  });
});

describe("a panel of another session", () => {
  const P = "home/S/One.pdf", Q = "home/S/Two.pdf";
  test("a file lands in it only with show: true, and never over unsaved work", async () => {
    const w = await world("pdfcraft", { [P]: pdfFile("one"), [Q]: pdfFile("two") });
    await w.tool("CreativeOpen", { path: P }, "s1");
    const r = await w.tool("CreativeOpen", { path: Q }, "s9");
    expect(r.error).toBe(true);
    expect(r.text).toBe("Two.pdf wasn't opened: this session has no PDF panel of its own, and the PDF panel of session s1 shows One.pdf. Pass show: true to open it there in place of One.pdf, or ask the person to open the PDF panel in this session.");
    expect(w.ctl.view.name).toBe("One.pdf");
    expect((await w.tool("CreativeOpen", { path: P }, "s9")).text).toBe("One.pdf is open already in the PDF panel of session s1: the tools work there, in front of the person.");
    await w.tool("CreativeExecute", { app: "pdf", command: "view.rotate.cw" }, "s1");
    await w.editor.refresh();
    expect((await w.tool("CreativeOpen", { path: Q, show: true }, "s9")).text).toBe("One.pdf has unsaved changes. Save it first, or pass discard: true");
    expect((w.craft as FakePdf).shown!.content).toBe("one+rot");
    await w.tool("CreativeSave", { app: "pdf" }, "s1");
    expect((await w.tool("CreativeOpen", { path: Q, show: true }, "s9")).text).toBe("Opened Two.pdf in the PDF panel of session s1.");
    expect(w.ctl.view.name).toBe("Two.pdf");
  });

  test("a picture is opened as the session's own copy; show: true opens it in the panel", async () => {
    const w = await photos({ [A]: png("a"), [B]: png("b") });
    await w.tool("CreativeOpen", { path: A }, "s1");
    const r = await w.tool("CreativeOpen", { path: B }, "s9");
    expect(r.error).toBe(false);
    expect(r.text).toContain("Opened B.png with PhotoCraft's command-line program");
    expect(r.text).toContain("The person doesn't see it: CreativeOpen with show: true opens it in the Photo panel of session s1, in place of A.png.");
    expect(w.ctl.view.name).toBe("A.png");
    expect((await w.tool("PhotoExecute", { command: "one" }, "s9")).text).toStartWith("In B.png (without the panel):");
    // The picture the panel keeps is not written by anybody's bot.
    expect((await w.tool("PhotoSave", { path: A, replace: true }, "s9")).text).toContain("A.png is open in the Photo panel of session s1");
    expect((await w.tool("CreativeOpen", { path: B, show: true }, "s9")).text).toStartWith("Opened B.png in the Photo panel of session s1.");
    expect(w.ctl.view.name).toBe("B.png");
  });

  test("a session with the panel: its file opens there, as before", async () => {
    const w = await photos({ [A]: png("a") });
    expect((await w.tool("CreativeOpen", { path: A }, "s1")).text).toBe("Opened A.png in Photo. A.png stays as it is: a save with no path writes a .psd beside it.");
  });
});

describe("what an answer says, and what a copy may write over", () => {
  test("each answer about a document names it, and the session when it isn't the caller's own", async () => {
    const w = await world("pdfcraft", { "home/S/One.pdf": pdfFile("one") });
    await w.tool("CreativeOpen", { path: "home/S/One.pdf" }, "s1");
    for (const [name, args] of [["CreativeExecute", { command: "view.rotate.cw" }], ["CreativeRequest", { method: "ui.state" }], ["CreativeScreenshot", {}]] as const) {
      expect((await w.tool(name, { app: "pdf", ...args }, "s1")).text).toStartWith("In One.pdf (the PDF panel):");
      expect((await w.tool(name, { app: "pdf", ...args }, "s9")).text).toStartWith("In One.pdf (the PDF panel of session s1):");
    }
    expect((await w.tool("CreativeSave", { app: "pdf" }, "s9")).text).toBe("Saved One.pdf to home/S/One.pdf (the PDF panel of session s1).");
  });

  test("a copy over another file that is there needs replace: true, and is never written over a file a panel has open", async () => {
    const w = await world("pdfcraft", { "home/S/One.pdf": pdfFile("one"), "home/S/Two.pdf": pdfFile("two") });
    await w.tool("CreativeOpen", { path: "home/S/One.pdf" }, "s1");
    const r = await w.tool("CreativeSave", { app: "pdf", path: "home/S/Two.pdf" }, "s1");
    expect(r.text).toBe("Not saved: Two.pdf is already there and isn't the open document. Pass replace: true to write over it, or give another path.");
    expect(textOf(w.fs.store.get("home/S/Two.pdf"))).toContain("two");
    expect((await w.tool("CreativeSave", { app: "pdf", path: "home/S/Two.pdf", replace: true }, "s1")).error).toBe(false);
    expect(textOf(w.fs.store.get("home/S/Two.pdf"))).toContain("one");
  });

  test("a file the person picked in Save as… is the open document's own: a bot's save to its path needs no replace, and names no other document", async () => {
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("a") });
    await w.tool("CreativeOpen", { path: "home/S/A.svg" }, "s1");
    await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 1 } }, "s1");
    w.picks.save = { grants: [{ token: "grant:Mine", name: "Mine.svg", kind: "file", access: "write" }] };
    const saving = w.ctl.saveAs();
    for (let i = 0; i < 100 && w.ctl.view.sheet === undefined; i++) await new Promise((r) => setTimeout(r, 5));
    w.ctl.answerSheet(true);
    expect(await saving).toMatchObject({ saved: true, name: "Mine.svg" });
    // The pick's place on the disk: the same file under its own path.
    w.fs.store.set("home/S/Mine.svg", w.fs.store.get("grant:Mine")!);
    await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 2 } }, "s1");
    expect((await w.tool("CreativeSave", { app: "vector", path: "home/S/Mine.svg" }, "s1")).text).toStartWith("Saved Mine.svg");
    expect(textOf(w.fs.store.get("home/S/Mine.svg"))).toContain('<rect x="1"/><rect x="2"/>');
  });

  test("a long answer comes whole: over 100,000 characters of a document, over 200 of Photo's commands", async () => {
    const w = await photos({ [A]: png("a") });
    await w.tool("CreativeOpen", { path: A }, "s1");
    const api = (globalThis as unknown as Record<string, { execute: (c: string) => Promise<unknown> }>).photocraft!;
    const real = api.execute;
    const layers = Array.from({ length: 4000 }, (_, i) => ({ id: i, name: `Layer number ${i}` }));
    api.execute = async (c: string, ...rest: unknown[]) => (c === "document.inspect" ? { name: "A.png", layers } : (real as (...a: unknown[]) => Promise<unknown>)(c, ...rest));
    const t = (await w.tool("CreativeInspect", { app: "photo" }, "s1")).text;
    expect(t.length).toBeGreaterThan(100_000);
    expect((JSON.parse(t.slice(t.indexOf("\n") + 1)) as { layers: unknown[] }).layers).toHaveLength(4000);
    const c = (await w.tool("PhotoCommands", {}, "s9")).text;
    expect(c).toContain("1200 of 1200 lines");
    expect(c).toContain("command.1199");
  });
});
