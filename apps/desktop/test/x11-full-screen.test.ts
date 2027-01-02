import { expect, test } from "bun:test";
import { x11FullScreen } from "../src/main/x11-full-screen";

test("the window in front says whether it fills the screen; no window, or no answer, is no", async () => {
  const says = (active: string, state: string) => async (args: string[]) => (args[0] === "-root" ? active : state);
  const front = "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007";
  expect(await x11FullScreen(says(front, "_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN, _NET_WM_STATE_FOCUSED"))).toBe(true);
  expect(await x11FullScreen(says(front, "_NET_WM_STATE(ATOM) = _NET_WM_STATE_MAXIMIZED_VERT"))).toBe(false);
  expect(await x11FullScreen(says("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0", "_NET_WM_STATE_FULLSCREEN"))).toBe(false);
  expect(await x11FullScreen(async () => { throw new Error("no display"); })).toBe(false);
});
