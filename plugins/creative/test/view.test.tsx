// A file only looked at (`file.view`): PDF takes presses, a drawing none; an editor that must restart to drop a change is restarted.
import { afterEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fakeApi, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { EditorLike, EditorStatus, OpenResult } from "../client/editor";
import { CreativeView } from "../client/index";
import { appById, type CreativeApp } from "../shared/apps";

afterEach(cleanup);

class Fake {
  status: EditorStatus = "ready";
  dirty = false;
  opened: string[] = [];
  seen: string[] = [];
  restarted = 0;
  answer: OpenResult = { opened: true };
  readonly canvas = document.createElement("canvas");
  #change = new Set<() => void>();
  constructor(readonly app: CreativeApp) { for (const t of ["pointerdown", "keydown"]) this.canvas.addEventListener(t, (e) => this.seen.push((e as KeyboardEvent).key ?? t)); }
  tell() { for (const f of [...this.#change]) f(); }
  async start() { this.tell(); }
  restart() { this.restarted++; }
  attach(el: HTMLElement) { el.append(this.canvas); }
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
  onPersonSave() { throw new Error("a view takes no save"); }
  async open(name: string): Promise<OpenResult> { this.opened.push(name); return this.answer; }
}

async function mount(app: string) {
  const editor = new Fake(appById(app)!);
  const api = fakeApi({ pluginId: "creative", host: { call: async () => { throw new Error("a view asks nothing of the host half"); }, on: () => () => undefined } });
  const found = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ glue: "g.js", wasm: "w.wasm", app: "a" })) as unknown as typeof fetch);
  const props = { id: "a", name: "plan.pdf", onNeed: () => undefined };
  const at = (p: object) => <TestLayer runtime={runtimeWith({ api: () => api })} pluginId="creative"><CreativeView app={editor.app} editor={editor as unknown as EditorLike} props={{ ...props, ...p }} /></TestLayer>;
  let ask = 0;
  const r = render(at({ onNeed: (_: string, n: number) => { ask = n; } }));
  await act(() => settle());
  r.rerender(at({ piece: { id: "a", ask, at: 0, dataBase64: "JVBERg==" } }));
  await act(() => settle());
  found.mockRestore();
  return editor;
}

test("a press reaches a PDF and not a drawing; neither is typed into", async () => {
  for (const [app, seen] of [["pdfcraft", ["pointerdown", "ArrowDown"]], ["vectorcraft", []]] as const) {
    const e = await mount(app);
    fireEvent.pointerDown(e.canvas);
    for (const key of ["x", "ArrowDown"]) fireEvent.keyDown(e.canvas, { key });
    expect([app, e.opened, e.seen]).toEqual([app, ["plan.pdf"], [...seen]]);
    cleanup();
  }
});

test("an editor that can't drop a change starts again; one that doesn't take the file says so", async () => {
  const e = await mount("pdfcraft");
  e.answer = { opened: false, reason: "it restarts", restarting: true };
  await act(async () => { fireEvent.pointerDown(e.canvas); e.dirty = true; e.tell(); await settle(); });
  expect([e.opened.length, e.restarted]).toEqual([2, 1]);
  cleanup();
  const no = await mount("figcraft");
  no.answer = { opened: false, reason: "no" };
  await act(async () => { no.dirty = true; no.tell(); await settle(); });
  expect(screen.queryByRole("alert")).toBeNull();
});
