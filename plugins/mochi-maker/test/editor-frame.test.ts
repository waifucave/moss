// The editor boots with `window.mochiDesktop` already in place: the file layer is on the editor's window before any of its
// script is added, and the addresses are under the download's base.
import { describe, expect, test } from "bun:test";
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
          window: new Proxy(win, { set(t, k, v) { ops.push(`set ${String(k)}`); (t as Record<string | symbol, unknown>)[k] = v; return true; } }),
          add(tag, attrs) { ops.push(`add ${tag} ${attrs.src ?? attrs.href ?? attrs.id ?? ""}`); },
          remove() { ops.push("remove"); },
        };
      },
    },
  };
}

describe("the editor's page", () => {
  test("the file layer is on the editor's window before any script is added", async () => {
    const { host, ops, win } = fakeHost();
    const desktop = { marker: true };
    const booted = await bootEditor(host, {}, desktop, { base: BASE, scripts: ["assets/index-AbC123.js"], styles: ["assets/index-XyZ.css"] });
    expect(win.mochiDesktop).toBe(desktop);
    expect(ops).toEqual([
      "create", "set mochiDesktop",
      "add div app", `add link ${BASE}assets/index-XyZ.css`, `add script ${BASE}assets/index-AbC123.js`,
    ]);
    expect(booted.mochi()).toBeUndefined();
    win.mochi = { ok: true };
    expect(booted.mochi()).toEqual({ ok: true });
  });

  test("a base with no closing slash still joins; scripts load in the order given", async () => {
    const { host, ops } = fakeHost();
    await bootEditor(host, {}, {}, { base: "/_x/mochi-maker/editor", scripts: ["a.js", "b.js"], styles: [] });
    expect(ops.filter((o) => o.startsWith("add script"))).toEqual(["add script /_x/mochi-maker/editor/a.js", "add script /_x/mochi-maker/editor/b.js"]);
  });

  test("a page with no script is an error and makes no frame", async () => {
    const { host, ops } = fakeHost();
    await expect(bootEditor(host, {}, {}, { base: BASE, scripts: [], styles: [] })).rejects.toThrow(/no script/);
    expect(ops).toEqual([]);
  });
});
