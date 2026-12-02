// NOTE for whoever comes next: under Bun, `os.userInfo().homedir` and `os.homedir()` BOTH follow `$HOME`; the account's real home comes only from the password database.
// A test process never makes a folder or a file in the account's REAL home (lane MQ, mq-17): the places the fence makes first (holder folders, login-start folders
// and empty files) are paths under the home, and a unit test that draws a sandbox against `os.homedir()` would otherwise make them in the developer's own home
// (the owner's `~/.oh-my-zsh` and `iTerm2/Scripts`, born by a compiled entry run with the real HOME). The account's home is the password database's
// (the password database's, never `$HOME`, which a test may point at a throwaway): a throwaway home is never refused.
// "A test process" is one whose unit-test preload called `markUnitTestProcess()`: an IN-PROCESS flag, never an environment variable, so no child inherits it, no person can set it
// and a release engine can't be switched into the guard (it would refuse folders the product itself makes). An acceptance daemon carries the keychain
// and home markers too, but it must behave like the product and is not the owner's-Mac hazard (it refuses to start without a throwaway home).
import { readFileSync, realpathSync } from "node:fs";
import { accountHome } from "../startup-guard";

let unitTestProcess = false;
/** Called once by `test/preload.ts`: this process is a unit-test process, so the guard is live in it. */
export function markUnitTestProcess(): void { unitTestProcess = true; }
/** Whether this process's preload marked it a unit-test process (the in-process flag above). */
export function isUnitTestProcess(): boolean { return unitTestProcess; }

/** Test seam: the account's home, instead of the password database's. */
let accountHomeOverride: string | undefined;
export function setAccountHomeForTest(home: string | undefined): void { accountHomeOverride = home; cached = undefined; }
let cached: string[] | undefined;

/** The account's home from the PASSWORD DATABASE, never from `$HOME` and never from `os.userInfo()`: Bun's `os.userInfo().homedir` (and `os.homedir()`) follow `$HOME`
 *  (measured: `HOME=/tmp/x bun -e 'os.userInfo().homedir'` prints `/tmp/x`), so a process whose `$HOME` is a throwaway (an acceptance daemon's peer home) would take
 *  that throwaway for the account's home and refuse its own. macOS: `accountHome()` (`getpwuid` through FFI, startup-guard.ts). Linux: `/etc/passwd` by uid, enough for a test-only guard; an account that lives in a directory service is unknown, and unknown means no guard. */
function accountHomes(): string[] {
  if (cached !== undefined) return cached;
  let h: string | undefined = accountHomeOverride;
  if (h === undefined) {
    try {
      const uid = process.getuid?.();
      if (process.platform === "linux" && uid !== undefined) {
        for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
          const f = line.split(":");
          if (f[2] === String(uid)) { h = f[5]; break; }
        }
      } else if (process.platform === "darwin") {
        h = accountHome(); // getpwuid(getuid())->pw_dir through FFI (startup-guard.ts, the keychain guard's own)
      }
    } catch { h = undefined; }
  }
  if (h === undefined || h === "" || h === "/") return (cached = []);
  let real = h;
  try { real = realpathSync(h); } catch { /* as given */ }
  return (cached = [...new Set([h, real])]);
}

/** The account's home folders (the same lookup the guard uses), for the preload's watch. */
export function accountHomeFolders(): string[] { return accountHomes(); }

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** Why `path` may not be made now, or undefined. `home` is the home the maker works for (the fence's, or the one `makeHolderFolders` roots at): the guard fires only when
 *  that home IS the account's own and `path` is in it, in a test process. A throwaway home, even one made INSIDE the account's home (a CI runner's work folder is under
 *  `/home/runner`; the first guard judged by path alone and refused it, which broke a peer's commands), is another home. A maker with no home to name is not guarded. */
export function realHomeRefusal(path: string, home: string | undefined, test: boolean = unitTestProcess): string | undefined {
  if (!test || home === undefined) return undefined;
  const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
  const mine = [home, real(home)];
  for (const h of accountHomes()) {
    if (!mine.includes(h)) continue;
    if (within(path, h) || within(real(path), h)) return `${path} is in the account's real home: a test process never makes anything there (give the test a throwaway home)`;
  }
  return undefined;
}
