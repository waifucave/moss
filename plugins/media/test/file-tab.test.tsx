// A project in a file tab of the MOSS app (`VideoEdit`), with the plugin's own half in the engine: its unsaved work has a copy on the disk, which the next
// page of the tab asks about, and which goes when the person closes the tab with its changes.
import "./setup";
import { afterEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { bridgeCalls, fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilmEditor } from "../client/editor";
import { VideoEdit } from "../client/index";
import * as host from "../host/index";
import { appById } from "../shared/apps";
import { disk, FakeFilm, projectFile } from "./world";

const homes: string[] = [];
afterEach(() => { cleanup(); host.stop(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function tab() {
  const path = "home/S/work/Edit.fcproj", app = appById("filmcraft")!, dataFolder = mkdtempSync(join(tmpdir(), "moss-film-tab-"));
  homes.push(dataFolder);
  const fs = disk({ [path]: projectFile([], 1) }), streams = fakeStreams(), files = fakeFiles({ stat: fs.stat, readBytes: fs.readBytes });
  host.start({ streams: streams.host, files: { ...files, ...fs }, storage: { dataFolder }, ui: { send: () => {} } } as never);
  const copies = () => { try { return readdirSync(join(dataFolder, "kept")).length; } catch { return 0; } };
  const until = async (is: () => unknown) => { for (let i = 0; i < 800 && !is(); i++) await act(() => Bun.sleep(10)); expect(!!is()).toBe(true); };
  const root = () => document.querySelector<HTMLElement>("[data-media-panel]");
  const page = () => {
    const editor = new FilmEditor(app, document, { confirmMs: 700, pollMs: 5, watchMs: 0, startMs: 700, nudgeMs: 10 });
    const film = new FakeFilm(editor.canvas);
    const api = fakeApi({ pluginId: "media", streams: streams.frame(), files, host: { call: async (m: string, a: unknown) => (host.ui as unknown as Record<string, (a: unknown) => unknown>)[m]!(a) as never, on: () => () => undefined } });
    const bundle = async () => ({ base: "http://localhost/_p/media/editors/filmcraft-web/", version: app.version, files: { glue: app.glue, wasm: app.wasm }, load: (async () => ({ default: async () => undefined, start: () => void setTimeout(() => editor.canvas.dispatchEvent(new Event("filmcraft:ready")), 2) })) as never });
    const runtime = runtimeWith({ api: () => api });
    const part = (closing?: true) => <TestLayer pluginId="media" runtime={runtime}><VideoEdit props={{ id: "tab-1", extension: "fcproj", path, ...(closing ? { closing } : {}) }} editor={editor} bundle={bundle} /></TestLayer>;
    const shown = render(part());
    return { film, close: () => shown.rerender(part(true)), stop: () => shown.unmount() };
  };
  const cut = () => act(async () => { await (globalThis as unknown as { filmcraft: { execute(c: string): Promise<unknown> } }).filmcraft.execute("sequence.addEdit"); });
  return { path, fs, copies, until, root, page, cut };
}

test("an unsaved video in a file tab has its copy on the disk; the page after it has the work back on Keep, and closing the tab with its changes takes the copy along", async () => {
  const { copies, until, root, page, cut } = tab();
  const first = page();
  await until(() => first.film.path !== undefined && first.film.clips === 1);
  await cut();
  await until(() => root()?.dataset.kept === "current");
  expect(copies()).toBe(1);
  first.stop();
  await act(() => settle());

  const next = page();
  await until(() => document.querySelector("[data-kept-keep]"));
  await act(async () => { fireEvent.click(document.querySelector("[data-kept-keep]")!); });
  await until(() => next.film.clips === 2);
  expect(copies()).toBe(1);
  await act(async () => next.close());
  await until(() => copies() === 0);
}, 30_000);

test("closed with its changes while their first copy is still being made: MOSS knows that the editor has to hear of it, no copy is left, and the project opens as its file has it", async () => {
  const { copies, until, root, page, cut } = tab(), digest = crypto.subtle.digest.bind(crypto.subtle);
  const first = page();
  await until(() => first.film.path !== undefined && first.film.clips === 1);
  let on!: () => void, reached = false;
  const going = new Promise<void>((ok) => { on = ok; });
  const sums = spyOn(crypto.subtle, "digest").mockImplementation((async (...x: Parameters<typeof digest>) => { reached = true; await going; return digest(...x); }) as never);
  try {
    await cut();
    await until(() => reached);
    expect([root()?.dataset.kept, bridgeCalls("holdAwake").at(-1)!.args]).toEqual(["none", [true, { kept: "older" }]]);
    await act(async () => first.close());
    on();
    await until(() => bridgeCalls("holdAwake").at(-1)!.args[0] === false);
    await act(() => settle());
  } finally {
    sums.mockRestore();
  }
  first.stop();
  await act(() => settle());
  expect(copies()).toBe(0);
  const next = page();
  await until(() => next.film.path !== undefined && next.film.clips === 1);
  await act(() => settle());
  expect(document.querySelector("[data-kept-offer]")).toBeNull();
}, 30_000);
