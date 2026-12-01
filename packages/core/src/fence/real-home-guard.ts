// A test process never makes a folder or a file in the account's REAL home (lane MQ, mq-17): the places the fence makes first (holder folders, login-start folders
// and empty files) are paths under the home, and a unit test that draws a sandbox against `os.homedir()` would otherwise make them in the developer's own home
// (the owner's `~/.oh-my-zsh` and `iTerm2/Scripts`, born by a compiled entry run with the real HOME). The account's home is the password database's
// (`os.userInfo().homedir`), never `$HOME`, which a test may point at a throwaway: a throwaway home is never refused.
// "Under test" is the one definition the keychain guards use (`underTest`) or the preload's own marker (`MOSS_TEST_WRITE_ROOT`).
import { realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { underTest } from "../auth/test-isolation";

function accountHomes(): string[] {
  try {
    const h = userInfo().homedir;
    if (h === "" || h === "/") return [];
    let real = h;
    try { real = realpathSync(h); } catch { /* the path as given */ }
    return [...new Set([h, real])];
  } catch { return []; }
}

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** Why `path` may not be made now, or undefined. `home` is the home the maker works for (the fence's, or the one `makeHolderFolders` roots at): the guard fires only when
 *  that home IS the account's own and `path` is in it, in a test process. A throwaway home, even one made INSIDE the account's home (a CI runner's work folder is under
 *  `/home/runner`; the first guard judged by path alone and refused it, which broke a peer's commands), is another home. A maker with no home to name is not guarded. */
export function realHomeRefusal(path: string, home: string | undefined, test: boolean = underTest() || process.env.MOSS_TEST_WRITE_ROOT !== undefined): string | undefined {
  if (!test || home === undefined) return undefined;
  const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
  const mine = [home, real(home)];
  for (const h of accountHomes()) {
    if (!mine.includes(h)) continue;
    if (within(path, h) || within(real(path), h)) return `${path} is in the account's real home: a test process never makes anything there (give the test a throwaway home)`;
  }
  return undefined;
}
