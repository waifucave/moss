// The Wayland portal's restore token: the desktop's way of keeping the person's choice in its dialog, so the next watch needs no one at
// the computer. The helper writes no file; the engine keeps the token in its own home, one for this computer, readable by its owner only
// (mode 0600), sends it back on the helper's `start`, `ask` and `permissions`, and replaces it with every new one the helper sends (a
// portal's token is good for one session). It is never logged and never sent to a viewer.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The most characters a restore token may have (a portal's are a UUID). */
export const RESTORE_TOKEN_MAX = 4096;

/** Where the token is kept. */
export interface RestoreTokenStore {
  read(): string | undefined;
  write(token: string): void;
}

/** A portal token: printable ASCII without spaces, 1 to `RESTORE_TOKEN_MAX` characters. The helper checks the same. */
export function validRestoreToken(t: unknown): t is string {
  return typeof t === "string" && t.length >= 1 && t.length <= RESTORE_TOKEN_MAX && /^[\x21-\x7e]+$/.test(t);
}

/** The token's file in a MOSS home. */
export function restoreTokenPath(mossHome: string): string {
  return join(mossHome, "screen", "wayland-restore-token");
}

/** The store over one file (`path` is asked for when first used). A file that can't be read, or holds no valid token, is no token. */
export function fileRestoreTokenStore(path: () => string): RestoreTokenStore {
  return {
    read() {
      try {
        const t = readFileSync(path(), "utf8").trim();
        return validRestoreToken(t) ? t : undefined;
      } catch {
        return undefined;
      }
    },
    write(token) {
      if (!validRestoreToken(token)) return;
      const file = path();
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, token, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    },
  };
}

/** A store in memory (tests). */
export function memoryRestoreTokenStore(initial?: string): RestoreTokenStore & { writes: number } {
  let token = initial;
  const s = {
    writes: 0,
    read: () => token,
    write: (t: string) => {
      if (!validRestoreToken(t)) return;
      token = t;
      s.writes++;
    },
  };
  return s;
}
