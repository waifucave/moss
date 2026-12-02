// Where the other computers' live folders are (lane XC; `mount/manager.ts`): each scratch folder's `home/`. Every
// caller's policy denies writes there (the fence's `policy()`, so every profile drawn from it has the deny: the agent
// runtime's settings, MOSS's own Seatbelt and bubblewrap fences), the session's own commands included, so no command
// can swap or rename a point; on macOS, where a live folder is a mount the whole account sees, reads too, a session's
// own `home/` read back for its own commands alone.
import { posix } from "node:path";
import type { Os } from "@waifucave/moss-protocol";

/** Every scratch folder's `home/` (a bot's, `scratch/<bot>/home`, and a botless session's, `scratch/_/<id>/home`) as
 *  deny patterns. None on Windows (the WinFsp volume's DACL is the boundary there). The MOSS home's own `[` is
 *  escaped, so it stays literal. */
export function mountHomePatterns(mossHome: string, os: Os): string[] {
  if (os === "windows") return [];
  const scratch = posix.join(mossHome, "scratch").replace(/\[/g, "[[]");
  return [`${scratch}/*/home`, `${scratch}/_/*/home`];
}
