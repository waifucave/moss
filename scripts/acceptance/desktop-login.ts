import { spawnSync } from "node:child_process";
import { fail } from "./example-steps";

/** What a desktop's login does, and a Linux runner's display had none: the person's service manager learns where the desktop is. Without it OpenSky can use no app
 *  here, a browser among them, and nobody is asked about one. Told before OpenSky first looks. (It is asked at its own socket: a run's session bus is a private
 *  one, which has no service manager on it.) */
export function desktopLogin(): void {
  if (process.env.CI !== "true" || process.platform !== "linux") return;
  const { DBUS_SESSION_BUS_ADDRESS: bus, ...env } = process.env;
  const names = Object.entries({ DISPLAY: env.DISPLAY, XAUTHORITY: env.XAUTHORITY, DBUS_SESSION_BUS_ADDRESS: bus }).flatMap(([k, v]) => (v ? [`${k}=${v}`] : []));
  const told = spawnSync("systemctl", ["--user", "set-environment", ...names], { encoding: "utf8", timeout: 10_000, env: { ...env, XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` } });
  if (told.status !== 0) fail(`the runner's service manager didn't take the display: ${told.stderr || told.error}`);
}
