// The editor boots with `window.mochiDesktop` already in place: the file layer is on the editor's window before any of its
// script is added, and the addresses are under the download's base.
import { describe, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { panelHost } from "../client/controls";
import { bootEditor, type FrameHost, type FrameWindow } from "../client/editor-frame";

const BASE = "/_x/mochi-maker/editor/";

function fakeHost(): { host: FrameHost; ops: string[]; win: FrameWindow & Record<string, unknown> } {
  const ops: string[] = [];
  const win: FrameWindow & Record<string, unknown> = {};
  return {
    ops, win,
    host: {
      create() {
        ops.push("create");
        return {
          frame: { tag: "iframe" },
          window: new Proxy(win, { set(t, k, v) { ops.push(`set ${String(k)}`); (t as Record<string | symbol, unknown>)[k] = v; return true; } }),
          add(tag, attrs) { ops.push(`add ${tag} ${attrs.href ?? attrs.id ?? ""}`); },
          remove() { ops.push("remove"); },
        };
      },
    },
  };
}

describe("the editor's page", () => {
  test("the editor finds MOSS's language on its window before any of its scripts runs, whatever the browser's is", async () => {
    for (const [chosen, told] of [["ja", "ja-JP"], ["en", "en-US"]] as const) {
      setWindowStrings({ lang: chosen, strings: {} });
      const { host, win } = fakeHost(), seen: unknown[] = [];
      await bootEditor(host, {}, {}, { base: BASE, scripts: ["assets/index.js"], styles: [] }, async () => void seen.push((win.mochiPanel as { language?: string }).language), panelHost);
      expect(seen).toEqual([told]);
    }
    setWindowStrings(EMPTY_STRINGS);
  });

  test("the editor's entry scripts are imported into the editor frame, in order, after the file layer is on its window", async () => {
    const { host, ops, win } = fakeHost();
    const desktop = { marker: true };
    const imports: [string, unknown][] = [];
    const booted = await bootEditor(host, {}, desktop, { base: BASE, scripts: ["assets/index-AbC123.js", "assets/second.js"], styles: ["assets/index-XyZ.css"] }, async (path, frame) => {
      imports.push([path, frame]);
      ops.push(`import ${path}`);
      if (path.endsWith("second.js")) win.mochi = { ok: true };
    });
    expect(win.mochiDesktop).toBe(desktop);
    expect(ops).toEqual([
      "create", "set mochiDesktop",
      "add div app", `add link ${BASE}assets/index-XyZ.css`, "import assets/index-AbC123.js", "import assets/second.js",
    ]);
    // Each import is given the editor's own frame element, and no script tag is added by hand.
    expect(imports).toEqual([["assets/index-AbC123.js", { tag: "iframe" }], ["assets/second.js", { tag: "iframe" }]]);
    expect(ops.some((o) => o.startsWith("add script"))).toBe(false);
    expect(booted.mochi()).toEqual({ ok: true });
  });

  test("the panel's host is on the editor's window before its scripts, made for the editor's own frame", async () => {
    const { host, ops, win } = fakeHost();
    await bootEditor(host, {}, {}, { base: BASE, scripts: ["a.js"], styles: [] }, async (path) => { ops.push(`import ${path}`); }, (frame) => ({ of: frame }));
    expect(win.mochiPanel).toEqual({ of: { tag: "iframe" } });
    expect(ops.indexOf("set mochiPanel")).toBeGreaterThan(-1);
    expect(ops.indexOf("set mochiPanel")).toBeLessThan(ops.indexOf("import a.js"));
  });

  test("a failed import shows a plain error and leaves no frame; the scripts after it are not run", async () => {
    const { host, ops } = fakeHost();
    const ran: string[] = [];
    await expect(bootEditor(host, {}, {}, { base: BASE, scripts: ["a.js", "b.js"], styles: [] }, async (path) => {
      ran.push(path);
      throw new Error("a.js did not load");
    })).rejects.toThrow("The editor could not be loaded: a.js did not load");
    expect(ran).toEqual(["a.js"]);
    expect(ops.at(-1)).toBe("remove");
  });

  test("a base with no closing slash still joins for the stylesheets", async () => {
    const { host, ops } = fakeHost();
    await bootEditor(host, {}, {}, { base: "/_x/mochi-maker/editor", scripts: ["a.js"], styles: ["s.css"] }, async () => {});
    expect(ops).toContain("add link /_x/mochi-maker/editor/s.css");
  });

  test("a page with no script is an error and makes no frame", async () => {
    const { host, ops } = fakeHost();
    await expect(bootEditor(host, {}, {}, { base: BASE, scripts: [], styles: [] }, async () => {})).rejects.toThrow(/no script/);
    expect(ops).toEqual([]);
  });
});
