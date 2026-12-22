import { beforeEach, expect, test } from "bun:test";
import { liveFrames, resetLiveFramesNotes, type LiveFrameLike } from "../src/main/live-frames";

const THROWN = "Render frame was disposed before WebFrameMain could be accessed";
/** A frame the page is removing, as Electron 45 shows it: detached, and its address throws when read. */
const gone = (): LiveFrameLike => ({ detached: true, get url(): string { throw new Error(THROWN); } });
/** A frame that goes between the check and the read: it says it is there, and its address throws. */
const racing = (): LiveFrameLike => ({ detached: false, isDestroyed: () => false, get url(): string { throw new Error(THROWN); } });
const page = (frames: LiveFrameLike[], destroyed = false) => ({ isDestroyed: () => destroyed, mainFrame: { framesInSubtree: frames } });

beforeEach(() => resetLiveFramesNotes());

test("a detached frame is left out and the frames around it are kept with their addresses", () => {
  const a = { url: "moss-plugin://moss/?mount=1", detached: false };
  const c = { url: "moss-sealed://card/?token=t", detached: false };
  const got = liveFrames(page([a, gone(), c]));
  expect(got.map((f) => f.url)).toEqual(["moss-plugin://moss/?mount=1", "moss-sealed://card/?token=t"]);
  expect(got[0]!.frame).toBe(a);
});

test("a destroyed frame is left out", () => {
  const f = { url: "moss-plugin://moss/", isDestroyed: () => true };
  expect(liveFrames(page([f]))).toEqual([]);
});

test("a frame that throws on reading its address after passing the check is left out, and nothing throws", () => {
  const a = { url: "moss-plugin://moss/" };
  expect(liveFrames(page([racing(), a])).map((f) => f.url)).toEqual(["moss-plugin://moss/"]);
});

test("a skipped frame is noted once per frame, and the exception's exact message once", () => {
  const lines: string[] = [];
  const f = gone();
  liveFrames(page([f]), (l) => lines.push(l));
  liveFrames(page([f, gone()]), (l) => lines.push(l));
  expect(lines.filter((l) => l.startsWith("frames: skipped")).length).toBe(2);
  expect(lines.filter((l) => l.includes(THROWN))).toEqual([`frames: reading a gone frame's address threw: Error: ${THROWN}`]);
});

test("a gone page, a page with no main frame, and a frame list that throws give no frames", () => {
  expect(liveFrames(page([{ url: "x" }], true))).toEqual([]);
  expect(liveFrames({ isDestroyed: () => false, mainFrame: null })).toEqual([]);
  expect(liveFrames({ isDestroyed: () => false, get mainFrame(): never { throw new Error("gone"); } })).toEqual([]);
});

test("each address is read once", () => {
  let reads = 0;
  const f = { get url(): string { reads++; return "moss-plugin://moss/"; } };
  liveFrames(page([f]));
  expect(reads).toBe(1);
});
