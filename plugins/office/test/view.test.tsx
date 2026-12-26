// A file only looked at (`file.view`): the editor gets its bytes piece by piece and nothing it does goes anywhere.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { bridgeCalls, fakeApi, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState } from "react";
import type { ViewPiece } from "../../../vendor/craft/view";
import type { EditorLike, EditorStatus, OpenResult } from "../client/editor";
import { OfficeView } from "../client/index";
import { appById, type OfficeApp } from "../shared/apps";

afterEach(cleanup);
const FILES: Record<string, Uint8Array> = { a: new Uint8Array([1, 2, 3, 4, 5, 6, 7]), b: new Uint8Array([9, 9]) };

class Fake {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  opened: [string, number[], boolean][] = [];
  answer: OpenResult = { opened: true };
  keys: string[] = [];
  readonly canvas = document.createElement("canvas");
  #change = new Set<() => void>();
  constructor(readonly app: OfficeApp) { for (const t of ["keydown", "pointerdown", "paste", "drop"]) this.canvas.addEventListener(t, (e) => this.keys.push((e as KeyboardEvent).key ?? t)); }
  tell() { for (const f of [...this.#change]) f(); }
  async start() { this.status = "ready"; this.tell(); }
  attach(el: HTMLElement) { el.append(this.canvas); }
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
  async call() { return {}; }
  onHeld() { throw new Error("a view takes no file from the editor"); }
  async open(name: string, bytes: Uint8Array, discard = false): Promise<OpenResult> { this.opened.push([name, [...bytes], discard]); this.dirty = false; return this.answer; }
}

function mount(app = "wordcraft", state: "ready" | "absent" = "ready", bundled?: string) {
  // The editor's build isn't in this checkout, so the file is shown through the download path; `bundled` has its own row below.
  const editor = new Fake({ ...appById(app)!, bundled }), calls: string[] = [], asks: number[] = [];
  let pick!: (id: string) => void;
  const api = fakeApi({
    pluginId: "office",
    downloads: { status: async () => ({ state, size: 1, ...(state === "ready" ? { base: "/_x/office/wordcraft/" } : {}) }), list: async () => [], fetch: async () => ({ base: "/" }), program: (async () => { throw new Error("no"); }) as never, import: (async () => ({})) as never, read: (async () => { throw new Error("no"); }) as never },
    host: { call: async (m: string) => { calls.push(m); return {} as never; }, on: () => { calls.push("on"); return () => undefined; } },
  });
  function Beside() {
    const [id, setId] = useState("a");
    const [piece, setPiece] = useState<ViewPiece | undefined>(undefined);
    pick = setId;
    return <OfficeView app={editor.app} editor={editor as unknown as EditorLike} props={{ id, name: `${id}.docx`, extension: "docx", ...(piece === undefined ? {} : { piece }), onNeed: (of, ask, at) => {
      asks.push(at);
      if (at < 0) return setPiece(undefined);
      const all = FILES[of]!, next = at + 3;
      setPiece({ id: of, ask, at, dataBase64: Buffer.from(all.slice(at, next)).toString("base64"), ...(next < all.length ? { next } : {}) });
    } }} />;
  }
  render(<TestLayer runtime={runtimeWith({ api: () => api })} pluginId="office"><Beside /></TestLayer>);
  return { editor, calls, asks, pick: (id: string) => act(async () => { pick(id); await settle(); }) };
}
const ready = () => act(() => settle());
const shown = () => document.querySelector("[data-office-view]")!.hasAttribute("data-shown");

describe("a file only looked at", () => {
  test("comes piece by piece, and the next one picked opens in the same editor; no bot can find it", async () => {
    const w = mount();
    await ready();
    expect([w.editor.opened, w.asks, shown()]).toEqual([[["a.docx", [1, 2, 3, 4, 5, 6, 7], true]], [0, 3, 6, -1], true]);
    await w.pick("b");
    expect([w.editor.opened.at(-1), shown(), w.calls]).toEqual([["b.docx", [9, 9], true], true, []]);
  });

  test("typing, pasting and dropping don't reach the editor; moving in it and copying do", async () => {
    const w = mount();
    await ready();
    for (const key of ["x", "Delete", "Enter", "PageDown", "ArrowDown"]) fireEvent.keyDown(w.editor.canvas, { key });
    fireEvent.keyDown(w.editor.canvas, { key: "s", metaKey: true });
    fireEvent.keyDown(w.editor.canvas, { key: "v", ctrlKey: true });
    fireEvent.keyDown(w.editor.canvas, { key: "c", metaKey: true });
    fireEvent.paste(w.editor.canvas);
    fireEvent.drop(w.editor.canvas);
    expect(w.editor.keys).toEqual(["PageDown", "ArrowDown", "c"]);
  });

  test("a document one of the editor's own buttons changed is opened again as it was, and that is said; one the editor calls changed by itself is left", async () => {
    const w = mount();
    await ready();
    await act(async () => { w.editor.dirty = true; w.editor.tell(); await settle(); });
    expect(w.editor.opened).toHaveLength(1);
    await act(async () => { w.editor.dirty = false; fireEvent.pointerDown(w.editor.canvas); w.editor.dirty = true; w.editor.tell(); await settle(); });
    expect([w.editor.opened.length, w.editor.opened[1]]).toEqual([2, ["a.docx", [1, 2, 3, 4, 5, 6, 7], true]]);
    expect(screen.getByRole("status").textContent).toBe("Changes aren't kept here. Open the file to change it.");
  });

  test("an editor that couldn't start says why, and a press starts its frame again", async () => {
    const w = mount();
    w.editor.start = async () => { w.editor.status = "failed"; w.editor.error = "no graphics (webgl2)"; w.editor.tell(); };
    await ready();
    expect(screen.getByRole("alert").querySelector("p")!.textContent).toBe("a.docx couldn't be shown here. Documents couldn't start: No graphics.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(bridgeCalls("reload")).toHaveLength(1);
  });

  test("a file the editor doesn't take says why, and is tried again by a press; an editor that isn't here yet is got by a press", async () => {
    const w = mount();
    w.editor.answer = { opened: false, reason: "Documents didn't show a.docx within 18 s (before: nothing read); the open document is unchanged" };
    await ready();
    expect([screen.getByRole("alert").querySelector("p")!.textContent, shown()]).toEqual(["a.docx couldn't be shown here. Documents didn't show a.docx within 18 s.", false]);
    // Once more, and it is there.
    w.editor.answer = { opened: true };
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); await settle(); });
    expect([w.editor.opened.length, screen.queryByRole("alert"), shown()]).toEqual([2, null, true]);
    cleanup();
    const none = mount("wordcraft", "absent");
    await ready();
    expect([screen.getByRole("button", { name: "Get the editor" }) !== null, none.editor.opened]).toEqual([true, []]);
    cleanup();
    // An editor that comes with MOSS, in a copy of MOSS without it: said, and nothing is offered.
    const lacks = mount("wordcraft", "ready", "editors/wordcraft-web");
    await ready();
    for (let i = 0; i < 100 && document.querySelector("[data-office-unbundled]") === null; i++) await act(() => new Promise((r) => setTimeout(r, 10)));
    expect([document.querySelector("[data-office-unbundled]") !== null, screen.queryByRole("button"), lacks.editor.opened]).toEqual([true, null, []]);
  });
});
