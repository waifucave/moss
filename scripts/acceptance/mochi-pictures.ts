// Mochi Maker inside MOSS Code for the picture run (craft-pictures.ts): the sample model of Mochi Maker's own repository opened in the
// panel, the states a person works in (a parameter held at its end, the parts, a mesh picked and edited, the timeline, physics, Home), and
// what must hold in each: the model is on the page, whole, with nothing open lying over it, in MOSS's colours and drawings.
//
// MOSS_MOCHI_SAMPLE is the sample's folder (samples/mochi at the build's commit; .github/workflows/picture-craft.yml checks it out).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import { fail, layerDocs, sleep, until, type ExampleCtx } from "./example-steps";

export const MOCHI_STATES = ["parameters", "parts", "selected", "mesh", "timeline", "physics", "home", "question"] as const;
export type MochiState = (typeof MOCHI_STATES)[number] | "model";

const EDITOR = "document.querySelector('iframe')?.contentWindow";

/** Runs a function's body in the editor's window (`w`; `e` its handle, `doc` its page) and gives what it returns. */
export async function inEditor<T>(ctx: ExampleCtx, plugin: string, body: string): Promise<T | undefined> {
  for (const d of await layerDocs(ctx.cdp, plugin)) {
    const v = await ctx.cdp.evaluate(d.session, `(async () => { const w = ${EDITOR}; if (!w?.mochiEditor) return ''; const e = w.mochiEditor, doc = w.document; ${body} })()`).catch((err: unknown) => {
      console.log(`mochi: ${String(err).slice(0, 300)}`);
      return undefined;
    });
    if (v !== undefined && v !== null && v !== "") return v as T;
  }
  return undefined;
}

/** Closes Home and opens the sample model, as File › Import Model does with a picked folder's files. */
export async function openMochi(ctx: ExampleCtx, plugin: string): Promise<string> {
  await until("Mochi Maker's bar of tools", 30_000, () => inEditor<boolean>(ctx, plugin, "return doc.querySelector('.bar') !== null;"));
  const folder = process.env.MOSS_MOCHI_SAMPLE ?? "";
  if (folder === "") return "NOT SHOWN: no sample model (MOSS_MOCHI_SAMPLE)";
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name)).map((p) => [p.slice(folder.length + 1).replaceAll("\\", "/"), readFileSync(p).toString("base64")]);
  await inEditor(ctx, plugin, `
    doc.querySelectorAll('.dialog .float-close').forEach((b) => b.click());
    await e.editor.importModel(new w.Map(${JSON.stringify(files)}.map(([name, data]) => [name, w.Uint8Array.from(w.atob(data), (c) => c.charCodeAt(0))])));
    return true;`);
  const drawn = await until("the sample model drawn", 60_000, () => inEditor<number>(ctx, plugin, "return e.viewport.model ? e.editor.view.ofKind('artMesh').length : '';"));
  return `the sample model, ${drawn} meshes`;
}

/** Brings the panel into one of the states, from the plain model. */
export async function showMochi(ctx: ExampleCtx, plugin: string, state: MochiState): Promise<void> {
  const to: Record<MochiState, string> = {
    model: "",
    parameters: "e.dock.show('parameter'); w.mochi.setPose({ ParamAngleZ: 30 });",
    parts: "e.dock.show('parts');",
    selected: "pick();",
    mesh: "pick(); e.keymap.run('mesh.toggle');",
    timeline: "e.playback.select(e.editor.view.ofKind('motion')[0].uid); e.dock.switchTo('animation');",
    physics: "e.keymap.run('model.physics');",
    home: "e.keymap.run('file.new');",
    // The panel's own question before MOSS's picker opens.
    question: "e.keymap.run('file.open');",
  };
  const done = await inEditor<string>(ctx, plugin, `
    const pick = () => e.editor.select(e.editor.view.ofKind('artMesh').find((m) => m.exportId === 'ArtMesh_Hair_front').uid, []);
    document.querySelector('[data-mochi-ask] button')?.click();
    if (e.editor.meshEdit) e.keymap.run('mesh.cancel');
    doc.querySelectorAll('.dialog .float-close').forEach((b) => b.click());
    e.dock.switchTo('modeling'); e.dock.setHideAll(true); e.playback.select(null); e.editor.select(null); w.mochi.setPose({ ParamAngleZ: 0 });
    ${to[state]}
    return 'shown';`);
  if (done !== "shown") fail(`Mochi Maker did not show ${state}`);
  await sleep(1_200);
}

/** What the panel shows, in a line, and what is wrong with it. */
export async function mochiLook(ctx: ExampleCtx, plugin: string, scheme: "light" | "dark"): Promise<{ line: string; problems: string[] }> {
  const line = await until(`Mochi Maker in ${scheme}`, 20_000, () => inEditor<string>(ctx, plugin, `
    if (doc.documentElement.dataset.appearance !== '${scheme}') return '';
    const shown = (el) => el.getBoundingClientRect().width > 0 && w.getComputedStyle(el).visibility !== 'hidden';
    const at = e.viewport.canvas.getBoundingClientRect(), m = [1e9, 1e9, -1e9, -1e9];
    for (const o of e.editor.view.ofKind('artMesh')) for (const [x, y] of e.viewport.meshScreen(o.uid) ?? []) {
      m[0] = Math.min(m[0], at.left + x); m[1] = Math.min(m[1], at.top + y); m[2] = Math.max(m[2], at.left + x); m[3] = Math.max(m[3], at.top + y);
    }
    const boxes = [...doc.querySelectorAll('.card, .dialog.modeless')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); });
    const bar = doc.querySelector('.bar'), dialog = doc.querySelector('.backdrop .dialog')?.getBoundingClientRect();
    const buttons = [...doc.querySelectorAll('.top .tb, .bar .tb, .bar .values:not(.main), .card-close')].filter(shown);
    const drawn = (b) => { const i = b.querySelector('svg[data-moss-icon]'), r = i?.getBoundingClientRect(); return i && r.width > 0 && r.width === r.height && parseFloat(w.getComputedStyle(i.querySelector('path')).strokeWidth) === ${art.stroke}; };
    return JSON.stringify({
      page: [w.innerWidth, w.innerHeight], model: m.map(Math.round), boxes, bar: bar.scrollWidth <= bar.clientWidth + 1,
      dialog: dialog ? [dialog.left, dialog.top, dialog.right, dialog.bottom].map(Math.round) : null,
      plain: buttons.filter((b) => !drawn(b) && b.dataset.testid !== 'mesh-cancel').map((b) => b.dataset.testid || b.title),
      ground: w.getComputedStyle(doc.querySelector('.page')).backgroundColor,
    });`));
  const v = JSON.parse(line) as { page: number[]; model: number[]; boxes: number[][]; bar: boolean; dialog: number[] | null; plain: string[]; ground: string };
  const [w = 0, h = 0] = v.page, [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = v.model;
  const inside = (b: number[]) => b[0]! >= 0 && b[1]! >= 0 && b[2]! <= w && b[3]! <= h;
  const problems: string[] = [];
  if (!(x1 - x0 > 60) || !inside(v.model)) problems.push(`the model isn't whole on the page (${v.model} of ${v.page})`);
  if (v.boxes.some((b) => b[0]! < x1 && b[2]! > x0 && b[1]! < y1 && b[3]! > y0)) problems.push(`something open lies over the model (${JSON.stringify(v.boxes)} over ${v.model})`);
  if (v.dialog !== null && !inside(v.dialog)) problems.push(`a dialog runs out of the panel (${v.dialog} of ${v.page})`);
  // The model fills the panel and has colours of its own, so the appearance is read from the ground it stands on.
  const ground = (v.ground.match(/\d+/g) ?? []).slice(0, 3).map(Number), light = ground.reduce((a, b) => a + b, 0) / 765;
  if (ground.length !== 3 || (scheme === "dark" ? light > 0.3 : light < 0.7)) problems.push(`the ground isn't ${scheme} (${v.ground})`);
  if (!v.bar) problems.push("the bar of tools is cut");
  if (v.plain.length > 0) problems.push(`controls without MOSS's drawing: ${v.plain.join(", ")}`);
  return { line, problems };
}
