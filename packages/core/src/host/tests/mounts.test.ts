// Which mount list a hello gets (lane HS over lane RT's door): MOSS Code's window keeps today's whole list only while no
// host owns the screen.
import { expect, test } from "bun:test";
import { LEGACY_CODE_MOUNTS, SURFACE_MOUNTS, type HostState } from "@waifucave/moss-protocol";
import { EngineSurfaceDoor } from "../../surfaces/door";
import { hostOwnsScreen } from "../mounts";

test("a window gets today's whole list with no host, its own once a host runs; the host and MOSS always their own", () => {
  let state: HostState | undefined;
  const door = new EngineSurfaceDoor({ legacy: () => !hostOwnsScreen(state) });
  let id = 1;
  const admit = (surface: "code" | "host" | "moss") => door.admit({ connId: id++, role: "app", surface } as never);
  const mountOf = (r: ReturnType<typeof admit>) => ("mount" in r ? r.mount : undefined);
  for (const s of [undefined, "stopped", "absent"] as const) { state = s; expect(mountOf(admit("code"))).toBe(LEGACY_CODE_MOUNTS); }
  for (const s of ["starting", "running", "safe-mode", "restarting"] as const) { state = s; expect(mountOf(admit("code"))).toBe(SURFACE_MOUNTS.code); }
  expect(mountOf(admit("moss"))).toBe(SURFACE_MOUNTS.moss);
});

// The reviewer's S1: a window's mount at the door follows the host's state after its hello, as the window re-mounts.
test("the surface door re-mounts each code window when the host's state changes, and says it once", async () => {
  const { EngineSurfaceDoor } = await import("../../surfaces/door");
  let owns = false;
  const door = new EngineSurfaceDoor({ legacy: () => !owns });
  let heard = 0;
  door.watch(() => heard++);
  door.admit({ connId: 1, role: "app", surface: "code" });
  const before = heard;
  owns = true;
  door.remount();
  expect(heard).toBe(before + 1);
  // Nothing changed: nobody hears it again.
  door.remount();
  expect(heard).toBe(before + 1);
  owns = false;
  door.remount();
  expect(heard).toBe(before + 2);
});

test("a host given up on: the door mounts a code window with none of the screen's surfaces", async () => {
  const { EngineSurfaceDoor } = await import("../../surfaces/door");
  let gaveUp = true, id = 1;
  const door = new EngineSurfaceDoor({ legacy: () => true, noSurfaces: () => gaveUp });
  const surfaces = () => { const r = door.admit({ connId: id++, role: "app", surface: "code" }); return "mount" in r && r.mount.points.includes("app.surface"); };
  expect(surfaces()).toBe(false);
  gaveUp = false;
  expect(surfaces()).toBe(true);
});

