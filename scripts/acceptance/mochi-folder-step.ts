// Mochi Maker's folders, over MOSS's own file layer (plugins/mochi-maker/client/editor-files.ts, the app's picker and the disk): a project
// belongs to the folder it was opened from or saved to, and to no other.
//
//  1. Project A is made and saved: the person is asked where, and picks A.
//  2. A new model from Home, then Save: the person is asked where. With no answer nothing is written; with B, B holds it.
//  3. A open again, a model brought in with File › Import Model, then Save: asked again, and C holds it.
//     Its exports: asked where before they are made, and E holds the .moc3, F the frames of its motion, which take long.
//  4. A open again, a .mochi.zip dropped on the editor, then Save: asked again, and D holds it.
// After each, every file of A is byte for byte what it was.
//
// Every one of these is pressed: in the editor's own menus, then on the panel's question (plugins/mochi-maker/client/ask.tsx), since MOSS
// opens its picker only for the page the person's own press landed in, and the editor is a frame of its own.
// The picker is the test build's: it answers from the unit's file, and an empty file is a person who cancels.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { crc32 } from "node:zlib";
import { UNIT_FILE_PICKS } from "./creative-step";
import { closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, until, type ExampleCtx } from "./example-steps";
import { inTreeHas, pressInTree } from "./editor-step";
import { inEditor } from "./mochi-pictures";

export const MOCHI_FOLDER_STEP = "Mochi Maker: with project A open, a new model, an imported model and a dropped .mochi.zip are each saved where the person picks, and A's files on disk stay as they were";

const PLUGIN = "mochi-maker";

/** Every file under a folder with its SHA-256. */
function filesOf(folder: string): string {
  const all = existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)) : [];
  return all.map((p) => `${relative(folder, p).replaceAll("\\", "/")} ${createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12)}`).sort().join("\n");
}

/** A folder's files as a zip, stored. */
function zipOf(folder: string, top: string): Buffer {
  const parts: Buffer[] = [], index: Buffer[] = [];
  let at = 0;
  const names = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  for (const p of names) {
    const data = readFileSync(p), name = Buffer.from(`${top}/${relative(folder, p).replaceAll("\\", "/")}`);
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(0x21, 8);
    facts.writeUInt32LE(crc32(data), 10);
    facts.writeUInt32LE(data.length, 14);
    facts.writeUInt32LE(data.length, 18);
    facts.writeUInt16LE(name.length, 22);
    const head = Buffer.concat([Buffer.from("PK\x03\x04"), facts, name]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.concat([Buffer.from("PK\x01\x02"), Buffer.from([20, 0]), facts, tail, name]));
    parts.push(head, data);
    at += head.length + data.length;
  }
  const list = Buffer.concat(index), end = Buffer.alloc(18);
  end.writeUInt16LE(names.length, 4);
  end.writeUInt16LE(names.length, 6);
  end.writeUInt32LE(list.length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, list, Buffer.from("PK\x05\x06"), end]);
}

/** The row, in a panel that is open and booted. */
export async function mochiFolders(ctx: ExampleCtx): Promise<string> {
  const root = join(ctx.userHome, "mochi-folders"), answers = join(ctx.root, UNIT_FILE_PICKS);
  const [a, b, c, d, out] = ["A", "B", "C", "D", "E"].map((n) => join(root, n)) as [string, string, string, string, string];
  for (const p of [a, b, c, d, out]) mkdirSync(p, { recursive: true });
  const editor = <T>(body: string) => inEditor<T>(ctx, PLUGIN, body);
  const state = async () => JSON.parse((await editor<string>("return JSON.stringify({ dir: e.desktop.dir, dirty: e.desktop.dirty, name: e.editor.name, says: doc.querySelector('[data-testid=status]')?.textContent ?? '', parameters: e.editor.view.ofKind('parameter').map((p) => p.exportId) });")) ?? fail("the editor gave no state")) as { dir: string | null; dirty: boolean; name: string; says: string; parameters: string[] };
  /** Presses what `find` (an expression over `doc`) names, as the person does. */
  const press = async (what: string, find: string) => {
    const at = await until(`${what} in the editor`, 20_000, async () => {
      for (const l of await layerDocs(ctx.cdp, PLUGIN)) {
        const p = await ctx.cdp.evaluate(l.session, `(() => { const f = document.querySelector('iframe'), doc = f?.contentDocument, el = doc && (${find}); if (!el || el.disabled) return ''; el.scrollIntoView({ block: 'nearest' }); const o = f.getBoundingClientRect(), r = el.getBoundingClientRect(); return r.width > 0 ? JSON.stringify([o.left + r.left + r.width / 2, o.top + r.top + r.height / 2]) : ''; })()`).catch(() => "");
        if (typeof p === "string" && p !== "") return { session: l.session, xy: JSON.parse(p) as [number, number] };
      }
      return undefined;
    });
    await ctx.cdp.click(at.session, at.xy[0], at.xy[1]);
    await sleep(200);
  };
  /** The panel's own question, answered with its button: the picker opens on that press. */
  const answer = async (what: string) => {
    const at = await until(`the panel's question for ${what}`, 60_000, async () => {
      for (const l of await layerDocs(ctx.cdp, PLUGIN)) {
        const c = await ctx.cdp.centerOf(l.session, "[data-mochi-ask] button:last-of-type").catch(() => undefined);
        if (c !== undefined) return { session: l.session, c };
      }
      return undefined;
    }, async () => JSON.stringify(await state()));
    await ctx.cdp.click(at.session, at.c.x, at.c.y);
    await sleep(200);
  };
  const button = (testid: string) => `doc.querySelector('[data-testid="${testid}"]')`;
  /** One entry of a menu: its button pressed, then the entry. */
  const choose = async (menu: string, entry: string) => {
    await press(`the menu ${menu}`, button(menu));
    await press(`${entry} in the menu`, `[...doc.querySelectorAll('.panel-menu button')].find((x) => x.querySelector('.label')?.textContent === ${JSON.stringify(entry)})`);
  };
  const mark = (id: string) => editor(`await w.mochi.run('Mark', [{ name: 'param.create', args: { exportId: '${id}', min: 0, max: 1, default: 0 } }]); return true;`);
  const pick = (folder: string | undefined) => writeFileSync(answers, folder === undefined ? "" : `folder=${folder}\n`);
  const holds = (folder: string, id: string) => existsSync(join(folder, "mochi-project.json")) && filesText(folder).includes(id);
  const filesText = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".json")).map((f) => readFileSync(join(f.parentPath, f.name), "utf8")).join("\n");
  /** Home's own New model, pressed once Home shows its recent projects: they come a moment after it opens, and Home's card, centred
   *  in the panel, moves its buttons as it grows. Then the new model is there: no folder, and nothing of the one before. */
  const newModel = async () => {
    await choose("project-name", "New Model");
    await until("Home with its recent projects", 20_000, async () => ((await editor<boolean>(`return ${button("home-new")} !== null && ((await e.desktop.api.recent()).length === 0 || ${button("home-recent")} !== null);`)) === true ? true : undefined));
    await press("Home's New model", button("home-new"));
    await until("the new model", 20_000, async () => { const s = await state(); return s.dir === null && s.parameters.every((p) => !p.startsWith("ParamIn")) ? true : undefined; }, async () => JSON.stringify(await state()));
  };
  /** Save, answered with a folder: the folder holds the marked model, and the editor says it is saved there. */
  const saveTo = async (folder: string, id: string, what: string) => {
    pick(folder);
    await choose("project-name", "Save");
    await answer(what);
    await until(`${what} saved where the person picked`, 60_000, async () => (holds(folder, id) && !(await state()).dirty ? true : undefined),
      async () => `the editor: ${JSON.stringify(await state())}; the folder: ${filesOf(folder) || "empty"}`);
    pick(undefined);
  };
  const openA = async () => {
    pick(a);
    await choose("project-name", "Open Project…");
    await answer("project A");
    await until("A open again", 60_000, async () => { const s = await state(); return s.dir !== null && s.parameters.includes("ParamInA") ? true : undefined; });
    pick(undefined);
  };
  try {
    pick(undefined);
    // Home lies over the panel as it opens.
    await editor("doc.querySelectorAll('.dialog .float-close').forEach((x) => x.click()); return true;");
    await newModel();
    await mark("ParamInA");
    await saveTo(a, "ParamInA", "project A");
    const before = filesOf(a);
    const keptA = (what: string) => { if (filesOf(a) !== before) fail(`A's files changed after ${what}:\n${before}\nnow:\n${filesOf(a)}`); };

    await newModel();
    await mark("ParamInB");
    if ((await state()).dir !== null) fail(`a new model still has a folder: ${JSON.stringify(await state())}`);
    await choose("project-name", "Save");
    await answer("a Save that is then cancelled in the picker");
    await sleep(2_000);
    const cancelled = await state();
    if (cancelled.dir !== null || !cancelled.dirty) fail(`Save with no folder picked: ${JSON.stringify(cancelled)}`);
    keptA("a Save whose question was cancelled");
    await saveTo(b, "ParamInB", "the new model");
    keptA("saving the new model");

    // Mochi Maker's own sample, as MOSS's picker hands a model folder over.
    const sample = process.env.MOSS_MOCHI_SAMPLE ?? "";
    let imported = "no sample model on this runner, so none was imported";
    if (sample !== "") {
      await openA();
      pick(sample);
      await choose("project-name", "Import Model…");
      // The first import says what may be imported; its button goes on to the picker.
      if ((await editor<boolean>(`return ${button("model-notice-ok")} !== null;`)) === true) await press("the import's notice", button("model-notice-ok"));
      await answer("the model to import");
      await until("the imported model", 60_000, async () => ((await state()).parameters.includes("ParamAngleZ") ? true : undefined), async () => JSON.stringify(await state()));
      // The import's report lies over the panel until it is closed.
      await editor("doc.querySelectorAll('.dialog .float-close').forEach((x) => x.click()); return true;");
      if ((await state()).dir !== null) fail("an imported model still has A's folder");
      await saveTo(c, "ParamAngleZ", "the imported model");
      keptA("saving the imported model");
      pick(out);
      await press("Export", button("share"));
      await press("the first export", "doc.querySelector('.panel-menu button')");
      await answer("the export");
      await until("the export where the person picked", 60_000, async () => (filesOf(out).includes(".moc3 ") ? true : undefined), async () => `the editor: ${JSON.stringify(await state())}; the folder: ${filesOf(out) || "empty"}`);
      keptA("the export");
      // One that takes long: the picker is asked before the frames are rendered, since the press is too old for it afterwards.
      const frames = join(root, "F");
      mkdirSync(frames, { recursive: true });
      pick(frames);
      await press("Export", button("share"));
      await press("Image Sequence… in the menu", button("menu-file.exportImages"));
      await press("the dialog's Export", button("movie-export"));
      await answer("the frames");
      const started = Date.now();
      await until("the motion's frames where the person picked", 300_000, async () => ((await editor<boolean>(`return ${button("movie-export")} === null;`)) === true ? true : undefined), async () => `the editor: ${JSON.stringify(await state())}; the folder: ${filesOf(frames).split("\n").length} files`);
      const took = Date.now() - started, count = filesOf(frames).split("\n").filter((l) => l.includes(".png ")).length;
      if (count === 0) fail(`the image sequence wrote no frame: ${JSON.stringify(await state())}`);
      keptA("the image sequence");
      imported = `the imported one in C, its export in E and its ${count} frames, ${(took / 1000).toFixed(1)} s after the press, in F`;
    }

    await openA();
    const zip = zipOf(b, "dropped.mochi").toString("base64");
    await editor(`
      const dt = new w.DataTransfer();
      dt.items.add(new w.File([w.Uint8Array.from(w.atob('${zip}'), (x) => x.charCodeAt(0))], 'dropped.mochi.zip'));
      w.dispatchEvent(new w.DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return true;`);
    await until("the dropped .mochi.zip open", 60_000, async () => ((await state()).parameters.includes("ParamInB") ? true : undefined));
    if ((await state()).dir !== null) fail("a dropped .mochi.zip still has A's folder");
    await saveTo(d, "ParamInB", "the dropped .mochi.zip");
    keptA("saving the dropped .mochi.zip");
    return `with project A open, each Save asked where: the new model is in B (nothing was written when the question was cancelled), ${imported}, the dropped .mochi.zip in D; A's ${before.split("\n").length} files on disk are byte for byte the same`;
  } finally {
    pick(undefined);
  }
}

/** The row for the app's own unit: opens the panel in the session's tab, and closes it saved. */
export async function mochiFolderStep(ctx: ExampleCtx): Promise<string> {
  await openOwnPanel(ctx.cdp, "Mochi Maker", 60_000);
  await until("the editor booted in the panel", 240_000, () => inEditor<boolean>(ctx, PLUGIN, "return e.desktop !== null && w.mochi !== undefined;"));
  const said = await mochiFolders(ctx).catch(async (error) => {
    // Unsaved work left open would have MOSS ask before every later row's switch of tab: closed as the person does.
    await closeOwnPanel(ctx.cdp, "Mochi Maker", 30_000, "mochi-maker#mochi-maker").catch(() => undefined);
    if (await until("the question", 5_000, async () => ((await inTreeHas(ctx, "[data-close-confirm]")) ? true : undefined)).catch(() => false)) await pressInTree(ctx, "Close anyway", "[data-close-confirm] button", "Close anyway", 10_000).catch(() => undefined);
    throw error;
  });
  await closeOwnPanel(ctx.cdp, "Mochi Maker", 30_000, "mochi-maker#mochi-maker");
  await until("the editor closed, with nothing unsaved to ask about", 30_000, async () => ((await layerDocs(ctx.cdp, PLUGIN)).length === 0 ? true : undefined));
  return said;
}
