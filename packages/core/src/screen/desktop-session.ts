// The desktop session a Linux helper is given: the seven variables of the person's signed-in desktop, and nothing else of the
// engine's environment. The engine is a `systemd --user` service that may start before the desktop does, so its own environment has
// none of them; the user manager has them once the desktop login imports them (`systemctl --user show-environment`, read the way
// `secrets/keyring-ask.ts` reads it). An engine that was itself started from a desktop (its own DISPLAY or WAYLAND_DISPLAY) and whose
// manager has none uses its own.
export const DESKTOP_SESSION_VARS = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"] as const;

/** Why a watch is refused when the user manager holds no desktop session. */
export const NO_DESKTOP_SESSION = "no one is signed in to a desktop on this environment";

export interface DesktopSession {
  /** Which display path the helper takes: X11, or Wayland through the desktop's portal. */
  type: "x11" | "wayland";
  /** The helper's whole environment. */
  env: Record<string, string>;
}

/** `KEY=value` lines of `systemctl --user show-environment`. A value the manager quoted (`$'…'`, for characters a line can't hold) is skipped. */
export function parseShowEnvironment(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const value = line.slice(eq + 1);
    if (value === "" || value.startsWith("$'")) continue;
    out[line.slice(0, eq)] = value;
  }
  return out;
}

function pick(from: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of DESKTOP_SESSION_VARS) {
    const v = from[k];
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

/** The session from the manager's text, else from the engine's own environment; `undefined` when neither has a display. */
export function desktopSessionFrom(manager: string, own: Readonly<Record<string, string | undefined>> = {}): DesktopSession | undefined {
  let env = pick(parseShowEnvironment(manager));
  if (env.DISPLAY === undefined && env.WAYLAND_DISPLAY === undefined) env = pick(own);
  if (env.DISPLAY === undefined && env.WAYLAND_DISPLAY === undefined) return undefined;
  const type = env.XDG_SESSION_TYPE === "wayland" || (env.XDG_SESSION_TYPE !== "x11" && env.WAYLAND_DISPLAY !== undefined) ? "wayland" : "x11";
  return { type, env };
}

/** Reads the manager (3 s at most); a manager that doesn't answer has no session. */
export async function readDesktopSession(own: Readonly<Record<string, string | undefined>> = process.env): Promise<DesktopSession | undefined> {
  let text = "";
  try {
    const p = Bun.spawn(["systemctl", "--user", "show-environment"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const timer = setTimeout(() => p.kill(), 3_000);
    try { text = await new Response(p.stdout).text(); } finally { clearTimeout(timer); }
  } catch {
    // No systemctl or no user manager: the engine's own environment is all there is.
  }
  return desktopSessionFrom(text, own);
}
