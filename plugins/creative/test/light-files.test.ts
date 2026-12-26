// Whose a file is that the photo library's editor hands out: the backup's, or the person's who pressed Export in the editor meanwhile.
import { afterEach, expect, test } from "bun:test";
import { LightEditor } from "../client/light";

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });

const ZIP = new Uint8Array([0x50, 0x4b, 3, 4]), JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

/** The panel's half with an editor whose answers `on` gives. */
async function editor(on: (id: string, save: (name: string, bytes: Uint8Array) => void) => void) {
  const tell = (type: string, detail?: unknown): void => { window.dispatchEvent(new CustomEvent(`lightcraft:${type}`, { detail })); };
  const save = (name: string, bytes: Uint8Array): void => tell("save", { name, bytes });
  globalThis.fetch = (async () => new Response(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), { headers: { "content-type": "application/wasm" } })) as unknown as typeof fetch;
  const light = new LightEditor();
  const persons: string[] = [];
  light.onFile((f) => { persons.push(f.name); });
  await light.start("http://localhost/editor/", async () => ({
    default: async () => {}, start: () => tell("ready"),
    command: (id: string) => { on(id, save); return JSON.stringify(id === "web.stats" ? { dirty: false, flushing: false } : {}); },
  }));
  expect([light.status, light.error]).toEqual(["ready", undefined]);
  return { light, persons };
}

test("a photo the person exports while the backup is being made is theirs, and the backup is the backup", async () => {
  const { light, persons } = await editor((id, save) => { if (id === "file.backupLibrary") { save("Quit-dog.jpg", JPG); setTimeout(() => save("library.zip", ZIP), 80); } });
  expect(await light.backup()).toEqual(ZIP);
  expect(persons).toEqual(["Quit-dog.jpg"]);
});

test("a photo MOSS exports is that photo, though the editor hands out another kind first", async () => {
  const { light, persons } = await editor((id, save) => { if (id === "app.export") { save("sheet.zip", ZIP); save("export.jpg", JPG); } });
  expect(await light.exportPhoto(1, "jpg")).toEqual(JPG);
  expect(persons).toEqual(["sheet.zip"]);
});

test("a backup that is no file of any kind is still said to be none", async () => {
  const { light, persons } = await editor((id, save) => { if (id === "file.backupLibrary") save("library.zip", new Uint8Array([1, 2, 3])); });
  await expect(light.backup()).rejects.toThrow("the editor's backup isn't a zip file");
  expect(persons).toEqual([]);
});
