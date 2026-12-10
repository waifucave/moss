// The editor boots with `window.mochiDesktop` already in place: the file layer is on the editor's window before any of its
// script is added, and the addresses are absolute paths under the editor's folder.
import { describe, expect, test } from "bun:test";
import { bootEditor, editorAssets, EDITOR_BASE, type FrameHost, type FrameWindow } from "../client/editor-frame";

const INDEX = `<!doctype html><html><head><meta charset="utf-8" /><title>Mochi Maker</title>
<link rel="icon" type="image/svg+xml" href="./mochi-maker.svg" />
<script type="module" crossorigin src="./assets/index-AbC123.js"></script>
<link rel="modulepreload" crossorigin href="./assets/vendor-9.js">
<link rel="stylesheet" crossorigin href="./assets/index-XyZ.css">
</head><body><div id="app"></div></body></html>`;

function fakeHost(html: string): { host: FrameHost; ops: string[]; win: FrameWindow & Record<string, unknown> } {
  const ops: string[] = [];
  const win: FrameWindow & Record<string, unknown> = {};
  return {
    ops, win,
    host: {
      create() {
        ops.push("create");
        return {
          window: new Proxy(win, { set(t, k, v) { ops.push(`set ${String(k)}`); (t as Record<string | symbol, unknown>)[k] = v; return true; } }),
          add(tag, attrs) { ops.push(`add ${tag} ${attrs.src ?? attrs.href ?? attrs.id ?? ""}`); },
          remove() { ops.push("remove"); },
        };
      },
      async fetchText(url) { ops.push(`fetch ${url}`); return html; },
    },
  };
}

describe("the editor's page", () => {
  test("its stylesheets and module scripts are found, as absolute paths under the editor's folder", () => {
    expect(editorAssets(INDEX, EDITOR_BASE)).toEqual({ styles: ["/_x/mochi-maker/editor/assets/index-XyZ.css"], scripts: ["/_x/mochi-maker/editor/assets/index-AbC123.js"] });
  });

  test("the file layer is on the editor's window before any script is added", async () => {
    const { host, ops, win } = fakeHost(INDEX);
    const desktop = { marker: true };
    const booted = await bootEditor(host, {}, desktop);
    expect(win.mochiDesktop).toBe(desktop);
    const set = ops.indexOf("set mochiDesktop");
    expect(set).toBeGreaterThan(-1);
    for (const op of ops.filter((o) => o.startsWith("add script"))) expect(ops.indexOf(op)).toBeGreaterThan(set);
    expect(ops).toEqual([
      "create", "set mochiDesktop", `fetch ${EDITOR_BASE}index.html`,
      "add div app", "add link /_x/mochi-maker/editor/assets/index-XyZ.css", "add script /_x/mochi-maker/editor/assets/index-AbC123.js",
    ]);
    expect(booted.mochi()).toBeUndefined();
    win.mochi = { ok: true };
    expect(booted.mochi()).toEqual({ ok: true });
  });

  test("a page with no script is an error and leaves no frame", async () => {
    const { host, ops } = fakeHost("<html><body></body></html>");
    await expect(bootEditor(host, {}, {})).rejects.toThrow(/no script/);
    expect(ops.at(-1)).toBe("remove");
  });
});
