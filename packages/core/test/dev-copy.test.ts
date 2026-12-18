// The dev copy's engine draws no island (src/dev-copy.ts): its cards go to the dev window, as for a host the engine gave up on.
import { describe, expect, test } from "bun:test";
import { DEV_COPY_ENV, devCopyNoIsland } from "../src/dev-copy";
import { FakeClock } from "../src/contracts/fakes/clock";
import { EngineCardRouter } from "../src/surfaces/card-router";
import { EngineSurfaceDoor } from "../src/surfaces/door";
import { cardPressGate } from "../src/surfaces/routing";

describe("the dev copy leaves the island out", () => {
  test("only with MOSS_DEV_COPY=1, on the dev profile, in a build that isn't a release", () => {
    expect(DEV_COPY_ENV).toBe("MOSS_DEV_COPY");
    expect(devCopyNoIsland({ MOSS_DEV_COPY: "1" }, "dev", false)).toBe(true);
    expect(devCopyNoIsland({}, "dev", false)).toBe(false);
    expect(devCopyNoIsland({ MOSS_DEV_COPY: "true" }, "dev", false)).toBe(false);
    expect(devCopyNoIsland({ MOSS_DEV_COPY: "1" }, "dist", false)).toBe(false);
    expect(devCopyNoIsland({ MOSS_DEV_COPY: "1" }, "dev", true)).toBe(false);
  });

  test("with it, MOSS Code's window mounts no island and nothing draws one (the router then places cards in the window)", () => {
    const door = new EngineSurfaceDoor({ legacy: () => true, noIsland: () => devCopyNoIsland({ MOSS_DEV_COPY: "1" }, "dev", false) });
    const admitted = door.admit({ connId: 1, role: "app", surface: "code" } as Parameters<EngineSurfaceDoor["admit"]>[0]);
    expect(admitted.ok).toBe(true);
    expect(door.islandLive()).toBe(false);
    expect(door.islandDrawer(1)).toBe(false);
    const withIsland = new EngineSurfaceDoor({ legacy: () => true, noIsland: () => devCopyNoIsland({}, "dev", false) });
    withIsland.admit({ connId: 1, role: "app", surface: "code" } as Parameters<EngineSurfaceDoor["admit"]>[0]);
    expect(withIsland.islandLive()).toBe(true);
  });

  test("a card then waits in MOSS Code's window (elsewhere, its fallback card) and the window's press is taken, never refused as the island's", () => {
    const door = new EngineSurfaceDoor({ legacy: () => true, noIsland: () => devCopyNoIsland({ MOSS_DEV_COPY: "1" }, "dev", false) });
    const router = new EngineCardRouter({ clock: new FakeClock(), hostLive: false });
    door.watch(() => router.hostLive(door.islandLive()));
    door.admit({ connId: 1, role: "app", surface: "code" } as Parameters<EngineSurfaceDoor["admit"]>[0]);
    router.report({ connId: 1, program: "code" }, { windows: [{ window: "main", focused: false, visible: true, showing: null }] });
    expect(router.pending({ id: "c1" })).toEqual({ kind: "elsewhere" });
    expect(cardPressGate({ door, router }, 1, "c1")).toBeUndefined();
  });
});
