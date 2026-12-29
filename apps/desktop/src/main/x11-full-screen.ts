// Whether the window in front fills its screen, on X11: the desktop's own two words (`_NET_ACTIVE_WINDOW`, `_NET_WM_STATE`), read with the
// system's `xprop`. Where there is no `xprop`, nothing is known and it is taken as no.
import { execFile } from "node:child_process";

type Run = (args: string[]) => Promise<string>;
let missing = false;
const xprop: Run = (args) => new Promise((resolve, reject) => {
  execFile("xprop", args, { timeout: 2_000, maxBuffer: 64 * 1024 }, (err, out) => {
    if (err !== null && (err as NodeJS.ErrnoException).code === "ENOENT") missing = true;
    if (err !== null) reject(err); else resolve(out);
  });
});

export async function x11FullScreen(run: Run = xprop): Promise<boolean> {
  if (run === xprop && missing) return false;
  try {
    const id = /window id # (0x[0-9a-f]+)/i.exec(await run(["-root", "_NET_ACTIVE_WINDOW"]))?.[1];
    if (id === undefined || /^0x0+$/.test(id)) return false;
    return (await run(["-id", id, "_NET_WM_STATE"])).includes("_NET_WM_STATE_FULLSCREEN");
  } catch { return false; }
}
