// The Photo library panel: the editor MOSS ships (found: it starts, no button; none: the panel says so with its credit), the once-only sentence, the
// header's buttons, and "Open in Photo library" as a way in.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LibraryOpen, LibraryPanel } from "../client/index";
import { bundledBase, type Bundled } from "../client/editor";
import { BackupStore } from "../host/library";
import { servePanel } from "../host/index";
import { Frames } from "../host/frames";
import { LIBRARY, LIBRARY_NOTICE } from "../shared/library";
import { disk } from "./world";
import { cleanTmp, FakeLight, tmpDir } from "./library-world";

afterEach(() => {
  cleanup();
  cleanTmp();
});

/** MOSS's build of the editor, found. */
const bundle = async (): Promise<Bundled> => ({ base: bundledBase("creative", LIBRARY.id), load: (async () => ({ default: async () => undefined })) as never });

function api(store: BackupStore, o: { calls?: { name: string; args: unknown }[] } = {}) {
  const streams = fakeStreams();
  const fs = disk({});
  const frames = new Frames();
  acceptChannels({ streams: streams.host }, "creative", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, () => store);
  });
  return fakeApi({
    pluginId: "creative",
    host: { call: (async (name: string, args: unknown) => { o.calls?.push({ name, args }); return { ok: true, delivered: true }; }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({ pickSave: async () => ({ cancelled: true }), pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
}

describe("the Photo library panel", () => {
  test("a build that is there starts the editor with no press; the header offers Add photos…, Export…, Back up… and Restore…", async () => {
    const light = new FakeLight({ created: false });
    const a = api(new BackupStore(tmpDir()));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} bundle={bundle} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    for (const b of ["Add photos…", "Export…", "Back up…", "Restore…"]) expect(screen.getByRole("button", { name: b })).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("ready");
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-library-photos")).toBe("24");
  });

  test("this MOSS has no build of it: the panel says so, with its credit and no button", async () => {
    const a = api(new BackupStore(tmpDir()));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={new FakeLight()} bundle={async () => undefined} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: /Get the editor|Try again/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Photo library" })).toBeTruthy();
    expect(screen.getByText(/comes with MOSS, and this copy of MOSS doesn't have it/)).toBeTruthy();
    expect(screen.getByText("Based on LightCraft 0.22.0 by the ArtCraft team (MIT or Apache-2.0), shipped unmodified from its GitHub release (it comes with MOSS).")).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("unbundled");
  });

  test("the sentence about where the photos live is shown once, and not again when the panel is opened again", async () => {
    const store = new BackupStore(tmpDir());
    const open = async () => {
      const light = new FakeLight({ created: false });
      const a = api(store);
      render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} bundle={bundle} /></TestLayer>);
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    };
    await open();
    expect(document.querySelector("[data-library-notice]")?.textContent).toContain(LIBRARY_NOTICE);
    cleanup();
    await open();
    expect(document.querySelector("[data-library-notice]")).toBeNull();
    expect(await store.noticeSeen()).toBe(true);
  });

  test("a failed backup is said in the panel", async () => {
    const light = new FakeLight({ created: false });
    light.failBackup = "disk full";
    const a = api(new BackupStore(tmpDir()));
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} bundle={bundle} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); await settle(); });
    await act(async () => { light.changed(); await new Promise((r) => setTimeout(r, 5_500)); await settle(); });
    expect(document.querySelector("[data-library-problem]")?.textContent).toBe("The library's backup could not be written: disk full");
  }, 15_000);
});

describe("Open in Photo library is a way in", () => {
  test("a button on the Files panel's side that adds the photo to the library (the panel first), and says so", async () => {
    const calls: { name: string; args: unknown }[] = [];
    const a = api(new BackupStore(tmpDir()), { calls });
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryOpen props={{ path: "home/me/Cat.jpg", extension: "jpg" }} /></TestLayer>);
    expect(document.querySelector("[data-creative-preview=lightcraft]")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Photo library" })); await settle(); });
    expect(calls).toEqual([{ name: "addPhoto", args: { path: "home/me/Cat.jpg" } }]);
    expect(screen.getByText("Added to Photo library.")).toBeTruthy();
  });
});
