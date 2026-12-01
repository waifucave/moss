// A test process never makes a folder or a file in the account's REAL home (lane MQ, mq-17): the places the fence makes first (holder folders, login-start folders
// and empty files) are paths under the home, and a unit test that draws a sandbox against `os.homedir()` would otherwise make them in the developer's own home
// (the owner's `~/.oh-my-zsh` and `iTerm2/Scripts`, born by a compiled entry run with the real HOME). The account's home is the password database's
// (`os.userInfo().homedir`), never `$HOME`, which a test may point at a throwaway: a throwaway home is never refused.
// "Under test" is the one definition the keychain guards use (`underTest`) or the preload's own marker (`MOSS_TEST_WRITE_ROOT`).
import { realpathSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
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

/** The folders a test (or a CI runner) puts its throwaway homes in: they can lie INSIDE the account's home (a runner's work folder is under `/home/runner`), and a throwaway home
 *  there is not the real one. The temp root, the preload's write root, the runner's temp folder, and a `$HOME` that is not the account's own. */
function throwawayRoots(): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p !== undefined && p !== "" && p !== "/") { out.push(p); try { out.push(realpathSync(p)); } catch { /* as given */ } } };
  add(tmpdir());
  add(process.env.MOSS_TEST_WRITE_ROOT);
  add(process.env.RUNNER_TEMP);
  add(process.env.TMPDIR);
  const h = process.env.HOME;
  if (h !== undefined && !accountHomes().includes(h) && !accountHomes().includes((() => { try { return realpathSync(h); } catch { return h; } })())) add(h);
  return out;
}

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** Why `path` may not be made now, or undefined: it lies in the account's real home (not in a throwaway root inside it) and this is a test process. */
export function realHomeRefusal(path: string, test: boolean = underTest() || process.env.MOSS_TEST_WRITE_ROOT !== undefined, roots: readonly string[] = throwawayRoots()): string | undefined {
  if (!test) return undefined;
  for (const h of accountHomes()) {
    if (!within(path, h)) continue;
    if (roots.some((r) => within(path, r))) continue;
    return `${path} is in the account's real home: a test process never makes anything there (give the test a throwaway home)`;
  }
  return undefined;
}
