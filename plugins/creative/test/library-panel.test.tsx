// The Photo library panel: checking first (never a flash of "Get the editor"), the card with its credit, the once-only sentence, the
// strip's menus, and "Open in Photo library" as a way in.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { bridgeCalls, fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LibraryOpen, LibraryPanel } from "../client/index";
import { BackupStore } from "../host/library";
import { servePanel } from "../host/index";
import { Frames } from "../host/frames";
import { LIBRARY, LIBRARY_NOTICE } from "../shared/library";
import { disk } from "./world";
import { cleanTmp, FakeLight, tmpDir } from "./library-world";

const manifests: ReturnType<typeof spyOn>[] = [];
afterEach(() => {
  cleanup();
  cleanTmp();
  for (const m of manifests.splice(0)) m.mockRestore();
});

/** The bundled editor's manifest answer (findBundled reads moss-editor.json by fetch). */
function bundledManifest(o: { pending?: Promise<Response> } = {}) {
  const m = spyOn(globalThis, "fetch").mockImplementation((() => o.pending ?? Promise.resolve(Response.json({ editor: LIBRARY.id, version: LIBRARY.version, boot: "moss-boot.js", glue: "lightcraft_web.js", wasm: "lightcraft_web_bg.wasm" }))) as unknown as typeof fetch);
  manifests.push(m);
  return m;
}

function api(status: DownloadStatus, store: BackupStore, o: { fetch?: () => Promise<{ base: string }>; calls?: { name: string; args: unknown }[] } = {}) {
  const streams = fakeStreams();
  const fs = disk({});
  const frames = new Frames();
  acceptChannels({ streams: streams.host }, "creative", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, () => store);
  });
  return fakeApi({
    pluginId: "creative",
    downloads: { status: async () => status, list: async () => [], fetch: o.fetch ?? (async () => ({ base: `/_x/creative/${LIBRARY.id}/` })), program: (async () => { throw new Error("no program"); }) as never, read: (async () => { throw new Error("no read"); }) as never, import: (async () => ({ default: async () => undefined })) as never },
    host: { call: (async (name: string, args: unknown) => { o.calls?.push({ name, args }); return { ok: true, delivered: true }; }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({ pickSave: async () => ({ cancelled: true }), pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
}

describe("the Photo library panel", () => {
  test("while the bundled build's manifest is unanswered it says Starting with no button and no download consulted; once it answers, the editor starts", async () => {
    const a = api({ state: "absent", size: LIBRARY.size }, new BackupStore(tmpDir()));
    (a.downloads as { status: unknown }).status = () => { throw new Error("a bundled editor is never downloaded"); };
    let answer!: (r: Response) => void;
    bundledManifest({ pending: new Promise<Response>((r) => (answer = r)) });
    const light = new FakeLight({ created: false });
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(screen.getByText("Starting Photo library…")).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-checking");
    await act(async () => { answer(Response.json({ editor: LIBRARY.id, version: LIBRARY.version, boot: "moss-boot.js", glue: "lightcraft_web.js", wasm: "lightcraft_web_bg.wasm" })); await settle(); });
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(light.log).toContain("start");
  });

  test("a build of MOSS missing the bundled editor says so, with no button", async () => {
    const a = api({ state: "absent", size: LIBRARY.size }, new BackupStore(tmpDir()));
    const m = spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 404 }));
    manifests.push(m);
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={new FakeLight()} /></TestLayer>);
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toBe("This build of MOSS is missing the Photo library editor.");
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-unbundled");
  });

  test("a download that is there starts the editor with no press; the strip's menus hold what goes in and out of the library", async () => {
    const light = new FakeLight({ created: false });
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, new BackupStore(tmpDir()));
    bundledManifest();
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    const strip = container.querySelector("[data-creative-toolbar]")!;
    expect([...strip.querySelectorAll("button")].map((x) => x.getAttribute("aria-label") ?? x.textContent)).toEqual(["Library", "Photo library", "Undo", "All options", "Share"]);
    const open = async (what: Element) => { await act(async () => { fireEvent.click(what); await settle(); }); return screen.getAllByRole("menuitem").map((x) => x.textContent); };
    expect(await open(strip.querySelector("[data-quiet-file]")!)).toEqual(["Add photos…", "Back up…", "Restore…", "Slideshow"]);
    expect(await open(screen.getByRole("button", { name: "Share" }))).toEqual(["Export this photo…", "Export with options…", "Contact sheet…", "Print…"]);
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("ready");
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-library-photos")).toBe("24");
  });

  test("the sentence about where the photos live is shown once, and not again when the panel is opened again", async () => {
    const store = new BackupStore(tmpDir());
    const open = async () => {
      const light = new FakeLight({ created: false });
      const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, store);
      bundledManifest();
      render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    };
    await open();
    expect(document.querySelector("[data-library-notice]")?.textContent).toContain(LIBRARY_NOTICE);
    cleanup();
    await open();
    expect(document.querySelector("[data-library-notice]")).toBeNull();
    expect(await store.noticeSeen()).toBe(true);
  });

  test("files the editor made are asked about in the panel, and are unsaved work until the person answers", async () => {
    const light = new FakeLight({ created: false });
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, new BackupStore(tmpDir()));
    bundledManifest();
    const holds = () => bridgeCalls("holdAwake").map((c) => c.args);
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    expect(holds()).toEqual([]);
    await act(async () => { for (let i = 1; i <= 12; i++) light.handOut(`Trip ${i}.jpg`, new Uint8Array([i])); await new Promise((r) => setTimeout(r, 600)); await settle(); });
    const card = document.querySelector("[data-library-made]")!;
    expect([...card.children].map((x) => x.textContent)).toEqual(["12 photos are ready.", "Save them…", "Don't save"]);
    // Held as work that asks before the panel is closed or MOSS quits.
    expect(holds()).toEqual([[true]]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Don't save" })); await settle(); });
    expect(document.querySelector("[data-library-made]")).toBeNull();
    expect(holds()).toEqual([[true], [false]]);
  });

  test("exported files that went with MOSS are said in the panel until the person presses OK", async () => {
    const store = new BackupStore(tmpDir());
    await store.waiting("a panel of the last run", ["Trip 1.jpg"]);
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, store);
    bundledManifest();
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={new FakeLight({ created: false })} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); await settle(); });
    const card = document.querySelector("[data-library-lost]")!;
    expect([...card.children].map((x) => x.textContent)).toEqual(["Trip 1.jpg wasn't saved last time. Export it again if you want it.", "OK"]);
    // Nothing is held: there is nothing left to save.
    expect(bridgeCalls("holdAwake")).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "OK" })); await new Promise((r) => setTimeout(r, 50)); await settle(); });
    expect(document.querySelector("[data-library-lost]")).toBeNull();
    expect(await store.lost()).toEqual([]);
  });

  test("a failed backup is said in the panel", async () => {
    const light = new FakeLight({ created: false });
    light.failBackup = "disk full";
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, new BackupStore(tmpDir()));
    bundledManifest();
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); await settle(); });
    await act(async () => { light.changed(); await new Promise((r) => setTimeout(r, 5_500)); await settle(); });
    expect(document.querySelector("[data-library-problem]")?.textContent).toBe("The library's backup could not be written: disk full");
  }, 15_000);
});

describe("Open in Photo library is a way in", () => {
  test("a button on the Files panel's side that adds the photo to the library (the panel first), and says so", async () => {
    const calls: { name: string; args: unknown }[] = [];
    const a = api({ state: "ready", size: LIBRARY.size, base: "x" }, new BackupStore(tmpDir()), { calls });
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryOpen props={{ path: "home/me/Cat.jpg", extension: "jpg" }} /></TestLayer>);
    expect(document.querySelector("[data-creative-preview=lightcraft]")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Photo library" })); await settle(); });
    expect(calls).toEqual([{ name: "addPhoto", args: { path: "home/me/Cat.jpg" } }]);
    expect(screen.getByText("Added to Photo library.")).toBeTruthy();
  });
});
