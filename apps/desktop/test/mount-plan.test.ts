// What each program runs from its mount list (lane HS).
import { expect, test } from "bun:test";
import { LEGACY_CODE_MOUNTS, SURFACE_MOUNTS } from "@waifucave/moss-protocol";
import { fallbackMayDraw, mountPlan, syncCodeTray } from "../src/main/mount-plan";
import { SystemKey } from "../src/main/system-key";

test("after the host goes away MOSS Code takes its icon and new-session key back exactly once", () => {
  const calls: string[] = [];
  const key = new SystemKey({ register: (k) => { calls.push("+" + k); return true; }, unregister: (k) => calls.push("-" + k), press() {} });
  let tray = true;
  let wanted = "N";
  key.set(wanted);
  const sync = (state: "running" | "stopped" | "absent") => syncCodeTray(
    mountPlan("code", SURFACE_MOUNTS.code, state, state === "absent"), tray,
    () => { calls.push("show"); tray = true; key.set(wanted); },
    () => { calls.push("remove"); tray = false; key.close(); },
  );
  sync("running");
  wanted = "J";
  sync("running");
  sync("absent");
  sync("stopped");
  expect(calls).toEqual(["+N", "remove", "-N", "show", "+J"]);
  expect(tray).toBe(true);
  sync("running");
  expect(tray).toBe(false);
  expect(calls.at(-1)).toBe("-J");
});

test("the host: no window, the screen's parts, the pages and the one menu-bar icon", () => {
  expect(mountPlan("host", SURFACE_MOUNTS.host)).toEqual({ mainWindow: false, surfaces: true, background: true, tray: "host", browser: true, drawsCards: true });
});

test("MOSS Code's window: everything while no host runs; only its window once one owns the screen, and back if it goes", () => {
  expect(mountPlan("code", LEGACY_CODE_MOUNTS)).toEqual({ mainWindow: true, surfaces: true, background: true, tray: "app", browser: true, drawsCards: true });
  expect(mountPlan("code", SURFACE_MOUNTS.code)).toEqual({ mainWindow: true, surfaces: false, background: false, tray: "none", browser: false, drawsCards: true });
  expect(mountPlan("code", LEGACY_CODE_MOUNTS, "running")).toEqual(mountPlan("code", SURFACE_MOUNTS.code));
  expect(mountPlan("code", LEGACY_CODE_MOUNTS, "absent").surfaces).toBe(true);
  // A window that said hello while a host ran takes the screen back once it hears the host went away.
  expect(mountPlan("code", SURFACE_MOUNTS.code, undefined).surfaces).toBe(false);
  expect(mountPlan("code", SURFACE_MOUNTS.code, "stopped")).toEqual(mountPlan("code", LEGACY_CODE_MOUNTS));
  // An engine from before the split names no mount: today's app, whole.
  expect(mountPlan("code", undefined).surfaces).toBe(true);
});

test("one card in one place: MOSS Code's window draws a card placed in it, and the net before any placement; the host never draws one", () => {
  const strip = { kind: "strip", program: "code", window: "main" } as const;
  const conversation = { kind: "conversation", program: "code", window: "main" } as const;
  const elsewhere = [{ kind: "elsewhere" }, { kind: "island" }, { kind: "strip", program: "moss", window: "main" }] as const;
  expect([strip, conversation, undefined].map((p) => fallbackMayDraw(p, true))).toEqual([true, true, true]);
  // One that waits for a window, and one in MOSS's own window, is not this app's to draw.
  expect(elsewhere.map((p) => fallbackMayDraw(p, true))).toEqual([false, false, false]);
  expect([strip, conversation, undefined, ...elsewhere].map((p) => fallbackMayDraw(p, mountPlan("host", undefined).mainWindow))).toEqual([false, false, false, false, false, false]);
});

test("a host the engine gave up on: the window takes back all but the screen's surfaces", () => {
  const plan = mountPlan("code", undefined, "absent", true);
  expect(plan).toMatchObject({ mainWindow: true, surfaces: false, background: true, browser: true, drawsCards: true });
  expect(mountPlan("code", undefined, "absent", false).surfaces).toBe(true);
  // The fourth argument decides it (the reviewer's point 3): ignored, the gave-up plan would be today's whole list.
  expect(mountPlan("code", undefined, "absent", true)).not.toEqual(mountPlan("code", undefined, "absent"));
  expect(mountPlan("code", undefined, "absent")).toEqual(mountPlan("code", undefined));
  // The engine's door says the same (`noSurfaces`): the window keeps everything else, its tray included.
  expect(mountPlan("code", undefined, "absent", true)).toEqual({ ...mountPlan("code", undefined), surfaces: false });
});
