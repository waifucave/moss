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
  } else if (panel instanceof FilmEditor || panel instanceof EffectEditor) {
    const before = new Set((await panel.mediaRows()).map(row => row.item));
    const imported = await panel.importMedia(documentName, bytes);
    // Reveal the normal playback and timeline controls, as in the full-window pictures.
    if (panel instanceof FilmEditor) {
      if (!imported.items.length) throw new Error("No clip returned for the sequence");
      await panel.call("execute", ["file.newSequenceFromClip", { items: imported.items }]);
    } else {
      // Motion returns a virtual path. Only its project inspector reports
      // the IDs of imported footage. Read that list once the composition is open.
      if (!imported.path) throw new Error("No path returned for the footage");
      await panel.call("execute", ["comp.new", { name: "Picture", width: 960, height: 540, frameRate: 24, duration: 2 }]);
      await panel.call("execute", ["layer.newSolid", { color: "#a16244" }]);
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
    if (id !== "gridcraft" && !(panel instanceof Editor) && panel.canvas.getAttribute("data-moss-appearance") !== mode) throw new Error(id + " did not receive the host theme");
  } else {
    await panel.call("execute", ownAppearance(id, mode)!);
  }
  // An editor in the Quiet style is pictured with the panel's own strip over it.
  if (quiet.includes(id)) {
    for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(cssProperty(name), String(value));
    document.body.style.fontFamily = 'Inter, system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif';
    const name = documentName.replace(/\.[^.]*$/, "");
    if (panel instanceof Editor) mountOffice(id, panel, name, mode);
    else mountStrip(id, panel.canvas, name, mode);
  }
  console.info("MOSS preview appearance");
  // Wait for the accepted document to pass through the browser's paint loop.
  await document.fonts.ready;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}
