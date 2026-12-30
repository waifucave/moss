// What a window had open, through the real handlers (`installIpc`): a window that asks as it starts is told what is kept. Electron sends the first value a
// handler sets as `returnValue` and no later one, so the event here takes one answer and no more.
import { expect, mock, test } from "bun:test";

const heard = new Map<string, (event: unknown, arg: unknown) => unknown>();
mock.module("electron", () => ({
  app: {}, protocol: {}, webFrameMain: { fromId: () => undefined },
  ipcMain: { handle: () => {}, on: (c: string, fn: never) => heard.set(c, fn), removeHandler: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { fromWebContents: () => ({ id: 7 }) },
}));

const frame = { processId: 1, routingId: 2, detached: false, url: "moss-plugin://moss/", osProcessId: 9, parent: null };
function asking() {
  const answers: unknown[] = [];
  const event = { senderFrame: frame, sender: {} };
  Object.defineProperty(event, "returnValue", { set: (v) => answers.push(v) });
  return { event, answers };
}
async function setup(own: () => { windowId: number } | undefined) {
  const { installIpc } = await import("../src/main/ui/electron");
  const kept = { boxes: { new: { words: "Words I had not sent", files: 0 } }, window: { tabs: ["s_a"] } };
  installIpc({ ownDocument: own, send: () => {} } as never, { kept: { here: (id: number) => ({ ...kept, id }) } } as never, () => {});
  return kept;
}

test("a window of the app's own is told what is kept, in the one answer it waits for", async () => {
  const kept = await setup(() => ({ windowId: 7 }));
  const a = asking();
  heard.get("moss:kept")!(a.event, { mount: "m1" });
  expect(a.answers).toEqual([{ ...kept, id: 7 }]);
});

test("any other document is answered with nothing, and never left waiting", async () => {
  for (const own of [() => undefined, () => { throw new Error("no such document"); }]) {
    await setup(own);
    const a = asking();
    heard.get("moss:kept")!(a.event, { mount: "m1" });
    expect(a.answers).toEqual([undefined]);
  }
});

test("a draft receipt goes through the owning window with its attachment IDs", async () => {
  const { installIpc } = await import("../src/main/ui/electron");
  const calls: unknown[] = [];
  installIpc({ ownDocument: () => ({ windowId: 7 }), send: () => {} } as never, {
    kept: { sent: (...args: unknown[]) => calls.push(args) },
  } as never, () => {});
  heard.get("moss:keep")!(asking().event, { mount: "m1", what: { sent: "s1", words: "Read this", files: ["place"] } });
  expect(calls).toEqual([[7, "s1", "Read this", ["place"]]]);
});

test("the app offers the draft's place as a token and keeps only the folder main knows for it", async () => {
  const { installIpc } = await import("../src/main/ui/electron");
  const root = "home/Laptop/Books/novels";
  const boxes: unknown[] = [];
  const part = { windowId: 7, pluginId: "moss/canvas" };
  installIpc({ ownDocument: () => part, ownPart: () => part, capabilitiesOf: () => new Set(["sessions.start"]), send: () => {} } as never, {
    kept: { here: (_id: number, offer: (p: string) => string) => offer(root), box: (...args: unknown[]) => boxes.push(args) },
  } as never, () => {});
  const a = asking();
  heard.get("moss:kept")!(a.event, { mount: "m1" });
  expect(a.answers).toHaveLength(1);
  expect(a.answers[0]).toMatch(/^pick-/);
  for (const folder of [a.answers[0], root]) heard.get("moss:keep")!(a.event, { mount: "m1", what: { box: "new", words: "Unsent", files: [], folder } });
  expect(boxes).toEqual([["new", "Unsent", [], root], ["new", "Unsent", [], null]]);
});
