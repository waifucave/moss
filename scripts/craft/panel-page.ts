// Browser entry for the CI canvas pictures. Use the same startup, open and
// import methods as the panel. Only the location of the web build is different.
import { ownAppearance } from "../../vendor/craft/own-appearance";
import { Editor } from "../../plugins/office/client/editor";
import { appById as office } from "../../plugins/office/shared/apps";
import { FigEditor, PdfEditor, VectorEditor } from "../../plugins/creative/client/editor";
import { LightEditor } from "../../plugins/creative/client/light";
import { appById as creative } from "../../plugins/creative/shared/apps";
import { LIBRARY } from "../../plugins/creative/shared/library";
import { FilmEditor } from "../../plugins/media/client/editor";
import { EffectEditor } from "../../plugins/media/client/effect-editor";
import { appById as media } from "../../plugins/media/shared/apps";
import type { Canvas } from "./panel-sample";
import { editorTheme } from "../../vendor/craft/host-theme";
import quiet from "../../vendor/craft/quiet/editors.json" with { type: "json" };
import { mountStrip } from "../../plugins/creative/test/strip";
import { mountStrip as mountMedia } from "../../plugins/media/test/strip";
import { mountStrip as mountOffice } from "../../plugins/office/test/strip";
import { cssProperty } from "../../packages/plugin-sdk/src/catalogs/tokens";
import theme from "../../plugins/moss/plugins/base-theme/theme.json" with { type: "json" };

interface Files { glue: string; wasm: string }

function client(id: Canvas, files: Files) {
  switch (id) {
    case "gridcraft": {
      // The Sheets panel's default look: MOSS's toolbar is the command bar.
      const sheets = new Editor({ ...office(id)!, ...files });
      sheets.setChrome("none");
      return sheets;
    }
    case "figcraft": return new FigEditor({ ...creative(id)!, ...files });
    case "wordcraft":
    case "deckcraft": return new Editor({ ...office(id)!, ...files });
    case "vectorcraft": return new VectorEditor({ ...creative(id)!, ...files });
    case "pdfcraft": return new PdfEditor({ ...creative(id)!, ...files });
    case "filmcraft": return new FilmEditor({ ...media(id)!, ...files });
    case "effectcraft": return new EffectEditor({ ...media(id)!, ...files });
    case "lightcraft":
      if (files.glue !== LIBRARY.glue || files.wasm !== LIBRARY.wasm) throw new Error("Unexpected Photo library web files");
      return new LightEditor();
  }
}

async function picture(draw: (c: CanvasRenderingContext2D) => void, width = 1040, height = 586): Promise<Uint8Array> {
  const c = Object.assign(document.createElement("canvas"), { width, height });
  draw(c.getContext("2d")!);
  return new Uint8Array(await (await new Promise<Blob>((done, failed) => c.toBlob(b => b === null ? failed(new Error("no picture")) : done(b)))).arrayBuffer());
}

/** A sun over a hill. */
function sky(c: CanvasRenderingContext2D, sun: number, [high, low, hill] = ["#a9c3dd", "#e8d5bd", "#70806a"]): void {
  const g = c.createLinearGradient(0, 0, 0, 586);
  g.addColorStop(0, high); g.addColorStop(0.46, high); g.addColorStop(0.6, low); g.addColorStop(1, low);
  c.fillStyle = g; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  c.fillStyle = "#fff1dc"; c.beginPath(); c.arc(sun, 238, 63, 0, 7); c.fill();
  c.fillStyle = hill; c.beginPath(); c.ellipse(500, c.canvas.height + 80, 820, 300, 0, 0, 7); c.fill();
}

/** A few photos of one morning, the last the one on show. */
async function morning(panel: LightEditor): Promise<void> {
  const shots: [name: string, sun: number, colours: [string, string, string], width: number, height: number][] = [
    ["Harbour.png", 240, ["#8fa9b8", "#d9cdb8", "#4f6069"], 1040, 693],
    ["Path.png", 400, ["#b9c9a9", "#efe3c4", "#6d7f58"], 693, 1040],
    ["Late light.png", 780, ["#c98f6b", "#efc79a", "#6a4a3c"], 1040, 693],
    ["Meadow.png", 180, ["#a8c6d6", "#dfe7cf", "#7f9a5e"], 1040, 780],
    ["Tower.png", 560, ["#97a0b8", "#d6cfd8", "#565a6e"], 693, 1040],
    ["Hill at dawn.png", 749, ["#a9c3dd", "#e8d5bd", "#70806a"], 1040, 693],
  ];
  for (const [name, sun, colours, width, height] of shots) await panel.add(name, await picture(c => sky(c, Math.min(sun, width - 90), colours), width, height));
}

/** An opening title for the same film: a sun that rises behind the hill, and the words that come in over it. */
async function dawnTitle(panel: EffectEditor): Promise<void> {
  const run = (command: string, params: object) => panel.call("execute", [command, params]) as Promise<{ layer: number }>;
  await panel.importMedia("Hill.png", await picture(c => {
    c.fillStyle = "#70806a"; c.beginPath(); c.ellipse(500, 666, 820, 300, 0, 0, 7); c.fill();
  }));
  await run("comp.new", { name: "Opening title", width: 1040, height: 586, frameRate: 25, duration: 8 });
  await run("layer.newSolid", { color: "#a9c3dd", name: "Sky" });
  const sun = (await run("layer.newShape", { kind: "ellipse", size: [126, 126], fill: "#fff1dc", position: [749, 420], name: "Sun" })).layer;
  // An import has no answer of its own: its item is in the project a moment later.
  let hill: number | undefined;
  for (let i = 0; i < 40 && hill === undefined; i++) {
    hill = (await panel.mediaRows()).find(row => row.name === "Hill.png")?.item;
    if (hill === undefined) await new Promise(done => setTimeout(done, 250));
  }
  if (hill === undefined) throw new Error("Hill.png isn't in the project");
  await run("layer.addItem", { item: hill });
  const words = (await run("layer.newText", { text: "Before the town wakes", size: 58, font: "Inter", fill: "#ffffff", position: [520, 470], name: "Title" })).layer;
  for (const [layer, path, time, value] of [[sun, "transform/position", 0, [749, 520, 0]], [sun, "transform/position", 4, [749, 238, 0]], [words, "transform/opacity", 1, 0], [words, "transform/opacity", 2.4, 100]] as const)
    await run("prop.addKey", { layer, path, time, value });
  await run("time.set", { time: 3.6 });
  await run("layer.select", { layers: [] });
}

/** The film the picked page has in its Video panel: a hill at dawn, a path, a title card, and a slow guitar under them. */
async function dawnFilm(panel: FilmEditor): Promise<void> {
  const words = (c: CanvasRenderingContext2D) => { c.fillStyle = "#fff"; c.font = "600 46px Inter, sans-serif"; c.textAlign = "center"; c.fillText("Before the town wakes", 520, 504); };
  // Twenty seconds of a quiet tone, 8000 samples a second, one channel.
  const sound = new Uint8Array(44 + 160_000), view = new DataView(sound.buffer);
  const say = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  say(0, "RIFF"); view.setUint32(4, 36 + 160_000, true); say(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true); say(36, "data"); view.setUint32(40, 160_000, true);
  for (let i = 0; i < 160_000; i++) sound[44 + i] = 128 + Math.round(20 * Math.sin(i / 6));
  const items: number[] = [];
  for (const [name, bytes] of [["Hill at dawn.png", await picture(c => { sky(c, 749); words(c); })], ["Path.png", await picture(c => sky(c, 300))], ["Title card.png", await picture(c => { c.fillStyle = "#70806a"; c.fillRect(0, 0, 1040, 586); words(c); })], ["Slow guitar.wav", sound]] as const) {
    const [item] = (await panel.importMedia(name, bytes)).items;
    if (item === undefined) throw new Error("No clip for " + name);
    items.push(item);
  }
  await panel.call("execute", ["file.newSequenceFromClip", { items: [items[0]] }]);
  for (const place of [[0, 0, 10.6], [1, 10.6, 8], [2, 18.6, 5.4], [3, 0, 18.8]] as const) await panel.call("execute", ["timeline.place", { item: items[place[0]], seconds: place[1], duration: { seconds: place[2] } }]);
  await panel.call("execute", ["playhead.set", { seconds: 7.6 }]);
}

export async function show(id: Canvas, files: Files, documentName: string) {
  const panel = client(id, files);
  const bytes = new Uint8Array(await (await fetch("/sample")).arrayBuffer());
  const base = new URL("/build/", location.href).href;
  console.info("MOSS preview starting");
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const mode = dark ? "dark" : "light";
  const bundled = panel instanceof VectorEditor || panel instanceof PdfEditor || panel instanceof LightEditor || panel instanceof FigEditor || quiet.includes(id) || id === "gridcraft";
  panel.attach(document.body);
  const tokens = { ...theme.tokens, ...(dark ? theme.dark.tokens : {}), appearance: mode };
  if (bundled && "setTheme" in panel) {
    panel.setTheme(editorTheme(tokens, id === "pdfcraft" ? { controlPin: null } : {}));
  }
  await panel.start(base, (file: string) => import(new URL(file, base).href));
  if (panel.status !== "ready") throw new Error(id + " did not start");
  console.info("MOSS preview ready");
  if (panel instanceof LightEditor) {
    const row = await panel.add(documentName, bytes);
    if (row.fileName !== documentName) throw new Error("Missing photo");
    if (quiet.includes(id)) {
      await morning(panel);
      await panel.command("photo.delete", { ids: [row.id] });
      await panel.command("view.detail", {});
    }
  } else if (panel instanceof FilmEditor || panel instanceof EffectEditor) {
    const before = new Set((await panel.mediaRows()).map(row => row.item));
    const imported = await panel.importMedia(documentName, bytes);
    // Reveal the normal playback and timeline controls, as in the full-window pictures.
    if (panel instanceof FilmEditor) {
      if (!imported.items.length) throw new Error("No clip returned for the sequence");
      if (quiet.includes(id)) await dawnFilm(panel);
      else await panel.call("execute", ["file.newSequenceFromClip", { items: imported.items }]);
    } else {
      // Motion returns a virtual path. Only its project inspector reports
      // the IDs of imported footage. Read that list once the composition is open.
      if (!imported.path) throw new Error("No path returned for the footage");
      await dawnTitle(panel);
    }
    const rows = await panel.mediaRows();
    if (!rows.some(row => !before.has(row.item) && row.status === "online"))
      throw new Error(id + " did not report new online media");
  } else {
    // Documents opens on its start screen with no window to inspect. Give
    // it the same blank document that the Office panel creates on first use.
    if (panel instanceof Editor && id === "wordcraft") {
      await panel.call("execute", ["file.new", {}]);
    }
    const result = await panel.open(documentName, bytes);
    if (!result.opened) {
      const step = result.reason.includes("wasn't tried") ? "list the initial documents" : "confirm the new document";
      throw new Error(id + " could not " + step);
    }
  }
  console.info("MOSS preview opened");
  // Three canvases receive the actual MOSS host theme. The others have
  // a light and dark of their own, by a command (own-appearance.ts).
  if (bundled) {
    if (id !== "gridcraft" && !(panel instanceof Editor || panel instanceof FilmEditor) && panel.canvas.getAttribute("data-moss-appearance") !== mode) throw new Error(id + " did not receive the host theme");
  } else {
    await panel.call("execute", ownAppearance(id, mode)!);
  }
  // An editor in the Quiet style is pictured with the panel's own strip over it.
  if (quiet.includes(id)) {
    for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(cssProperty(name), String(value));
    document.body.style.fontFamily = 'Inter, system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif';
    const name = documentName.replace(/\.[^.]*$/, "");
    if (panel instanceof Editor) mountOffice(id, panel, name, mode);
    else if (panel instanceof FilmEditor || panel instanceof EffectEditor) mountMedia(id, panel, name, mode);
    else mountStrip(id, panel.canvas, name, mode);
  }
  console.info("MOSS preview appearance");
  // Wait for the accepted document to pass through the browser's paint loop.
  await document.fonts.ready;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}
