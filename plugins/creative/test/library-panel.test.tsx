// The Photo library panel: checking first (never a flash of "Get the editor"), the card with its credit, the once-only sentence, the
// header's buttons, and "Open in Photo library" as a way in.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LibraryOpen, LibraryPanel } from "../client/index";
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
  test("while the download's status is unanswered it says Starting with no button; absent shows 'Get the editor' with its size, source and credit", async () => {
    const a = api({ state: "absent", size: LIBRARY.size }, new BackupStore(tmpDir()));
    let answer!: (s: DownloadStatus) => void;
    (a.downloads as { status: unknown }).status = () => new Promise<DownloadStatus>((r) => (answer = r));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={new FakeLight()} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(screen.getByText("Starting Photo library…")).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-checking");
    await act(async () => { answer({ state: "absent", size: LIBRARY.size }); await settle(); });
    expect(screen.getByRole("heading", { name: "Photo library" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get the editor" })).toBeTruthy();
    expect(screen.getByText(/from github\.com\/storytold\/lightcraft/)).toBeTruthy();
    expect(screen.getByText("Based on LightCraft 0.22.0 by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from its GitHub release.")).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-absent");
  });

  test("a download that is there starts the editor with no press; the header offers Add photos…, Export…, Back up… and Restore…", async () => {
    const light = new FakeLight({ created: false });
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, new BackupStore(tmpDir()));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><LibraryPanel editor={light} /></TestLayer>);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); await settle(); });
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    for (const b of ["Add photos…", "Export…", "Back up…", "Restore…"]) expect(screen.getByRole("button", { name: b })).toBeTruthy();
    expect([...document.querySelectorAll(".creative__actions [data-moss-icon]")].map(el => el.getAttribute("data-moss-icon")))
      .toEqual(["photo-add", "export-file", "photo-backup", "restore"]);
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("ready");
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-library-photos")).toBe("24");
  });

  test("the sentence about where the photos live is shown once, and not again when the panel is opened again", async () => {
    const store = new BackupStore(tmpDir());
    const open = async () => {
      const light = new FakeLight({ created: false });
      const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, store);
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

  test("a failed backup is said in the panel", async () => {
    const light = new FakeLight({ created: false });
    light.failBackup = "disk full";
    const a = api({ state: "ready", size: LIBRARY.size, base: `/_x/creative/${LIBRARY.id}/` }, new BackupStore(tmpDir()));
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
