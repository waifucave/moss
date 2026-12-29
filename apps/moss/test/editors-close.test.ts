// MOSS closes with changes the person discards (main/editors.ts): each editor that holds some is told first, for at most a second.
import { expect, mock, test } from "bun:test";

mock.module("electron", () => ({ dialog: {}, ipcMain: {}, app: {}, webFrameMain: {}, BrowserWindow: class {}, nativeTheme: {}, net: {}, protocol: {}, screen: {}, session: {}, shell: {} }));
const { Editors } = await import("../src/main/editors");

test("the editors with changes are told, and MOSS waits until none holds any, or a second is up", async () => {
  const editors = new Editors({} as never), told: string[] = [];
  const open = (name: string, held: boolean, answers = true) => {
    const doc = { held, frame: { detached: false, send: () => { told.push(name); if (answers) setTimeout(() => { doc.held = false; }, 30); } } };
    (editors as unknown as { frames: Map<string, unknown> }).frames.set(name, doc);
  };
  open("a", true);
  open("b", false);
  await editors.letGo();
  expect([told, editors.dirty]).toEqual([["a"], false]);
  open("c", true, false);
  await editors.letGo(60);
  expect([told, editors.dirty]).toEqual([["a", "c"], true]);
});
