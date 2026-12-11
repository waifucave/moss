// Parity row, Linux: a local agent (the person's own CLI, run as the person) keeps the session bus and the display, so
// its keyring sign-in and its browser sign-in page work as they do in the person's own terminal.
import { describe, expect, test } from "bun:test";
import { buildAgentEnv } from "../../../src/agents/process/launch";

describe.skipIf(process.platform !== "linux")("parity · linux · an agent's environment", () => {
  test("a local agent's environment carries the session bus and the display", () => {
    const base = {
      PATH: "/usr/bin",
      HOME: "/home/dummy",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "wayland-0",
      XAUTHORITY: "/home/dummy/.Xauthority",
      XDG_CURRENT_DESKTOP: "GNOME",
      XDG_SESSION_TYPE: "wayland",
      XDG_RUNTIME_DIR: "/run/user/1000",
      MOSS_SECRET: "dummy123",
    };
    const env = buildAgentEnv([], {}, base);
    const names = ["DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "XDG_RUNTIME_DIR"];
    const carried = Object.fromEntries(names.map((n) => [n, env[n] === base[n as keyof typeof base]]));
    console.log(`[parity] linux agent env carried: ${JSON.stringify(carried)}; MOSS_SECRET carried: ${"MOSS_SECRET" in env}`);
    for (const n of names) expect(env[n]).toBe(base[n as keyof typeof base]);
    expect("MOSS_SECRET" in env).toBe(false);
  });
});
