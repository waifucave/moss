// Whether another program fills the screen now, as Windows itself says it (`SHQueryUserNotificationState`: a full-screen program, a game, a
// presentation), so that nothing of ours stands over it. No window is listed and nothing on the screen is read. macOS and Linux are asked by
// the background program itself (apps/desktop, `filledNow`).
let read: ((out: Uint8Array) => number) | null | undefined;

/** The states in which something fills the screen: busy (a full-screen program), a Direct3D full screen, presentation settings. */
export const fillsScreen = (state: number): boolean => state === 2 || state === 3 || state === 4;

export function screenFilled(os: string = process.platform): boolean {
  if (os !== "win32") return false;
  if (read === undefined) {
    try {
      const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
      const lib = dlopen("shell32.dll", { SHQueryUserNotificationState: { args: [FFIType.ptr], returns: FFIType.i32 } });
      read = (out) => lib.symbols.SHQueryUserNotificationState(ptr(out));
    } catch { read = null; }
  }
  if (read === null) return false;
  const out = new Uint8Array(4);
  return read(out) === 0 && fillsScreen(new DataView(out.buffer).getInt32(0, true));
}
