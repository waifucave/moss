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

/** Why `path` may not be made now, or undefined: it lies in the account's real home and this is a test process. */
export function realHomeRefusal(path: string, test: boolean = underTest() || process.env.MOSS_TEST_WRITE_ROOT !== undefined): string | undefined {
  if (!test) return undefined;
  for (const h of accountHomes()) {
    if (path === h || path.startsWith(h.endsWith("/") ? h : `${h}/`)) return `${path} is in the account's real home: a test process never makes anything there (give the test a throwaway home)`;
  }
  return undefined;
}
