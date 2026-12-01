// What the MOSS fence's refusal of a command's own user namespaces (`--unshare-user --disable-userns`, fence/linux-bwrap.ts `userns`) changes, MEASURED on a runner: each probe is run through the
// engine's own fence (`fencedSpawner`, a bot's Bash: the door the Linux fence is built for) once with the new default (`denied`) and once with the older shape (`allowed`), and the table says
// works / refused and the first words of the error. Printed as `userns: <probe>: default <works|refused|not here> (<error>) | allowed <...>`. Run by the `core · linux` job's shard 1.
//
//   bun scripts/release/fence-userns-check.ts
//
// It fails (exit 1) only when the fence's own contract doesn't hold: a control command that does not run; or, where bubblewrap has the flag, `unshare -Ur true` still working under the default while
// it works under `allowed` (the refusal would be a lie). Every other row is a fact for the table. A disposable runner only (GITHUB_ACTIONS), as an ordinary user.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../packages/core/src/fence/fence";
import { fencedSpawner } from "../../packages/core/src/fence/fenced-process";
import type { FencedRunResult } from "../../packages/core/src/fence/spawn";

const say = (line: string): void => console.log(`userns: ${line}`);
if (process.platform !== "linux") { say("not Linux"); process.exit(2); }
if (process.env.GITHUB_ACTIONS !== "true") { say("runs on a disposable GitHub runner only"); process.exit(2); }
if (process.getuid?.() === 0) { say("must run as an ordinary user, not root"); process.exit(2); }

const sh = (cmd: string, ms = 120_000): string => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: ms });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
};
say(`release: ${sh("lsb_release -ds")}; kernel ${sh("uname -r")}; restriction kernel.apparmor_restrict_unprivileged_userns=${sh("sysctl -n kernel.apparmor_restrict_unprivileged_userns")}`);
say(`bwrap: ${sh("bwrap --version")}; takes --disable-userns: ${/--disable-userns/.test(sh("bwrap --help 2>&1"))}`);
say(`tools: ${["google-chrome", "chromium", "podman", "buildah", "flatpak-builder", "npm", "node"].map((t) => `${t}=${sh(`command -v ${t}`) || "no"}`).join(" ")}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-userns-")));
const home = join(root, "home");
const project = join(home, "project");
for (const d of [join(home, ".moss"), project, join(root, "tmp")]) mkdirSync(d, { recursive: true });
const problems: string[] = [];
try {
  // Prepared OUTSIDE the fence (it has no network): Playwright's Chromium in the project folder, for the probes that start it inside.
  const pw = join(project, "pw");
  mkdirSync(pw, { recursive: true });
  writeFileSync(join(pw, "package.json"), JSON.stringify({ name: "pw-probe", private: true }));
  const prep = sh(`cd '${pw}' && npm i --no-audit --no-fund playwright-core@1.49.1 >/dev/null 2>&1 && PLAYWRIGHT_BROWSERS_PATH='${pw}/browsers' npx playwright-core install chromium 2>&1 | tail -2`, 300_000);
  const havePw = existsSync(join(pw, "browsers"));
  say(`playwright chromium prepared outside the fence: ${havePw} (${prep.replace(/\s+/g, " ").slice(0, 160)})`);
  writeFileSync(join(pw, "launch.js"), [
    "const { chromium } = require('playwright-core');",
    "(async () => { try { const b = await chromium.launch({ chromiumSandbox: process.env.PW_SANDBOX === '1', args: process.env.PW_SANDBOX === '1' ? [] : ['--no-sandbox'] });",
    "  const p = await b.newPage(); await p.setContent('<p>hi</p>'); console.log('LAUNCHED', await p.textContent('p')); await b.close(); } catch (e) { console.log('LAUNCH-FAILED', String(e.message).split('\\n').slice(0, 3).join(' | ')); process.exit(1); } })();",
  ].join("\n"));
  const electron = ["apps/desktop/node_modules/electron/dist/electron", "node_modules/electron/dist/electron"].map((p) => join(process.cwd(), p)).find((p) => existsSync(p));
  say(`electron binary: ${electron ?? "none in this checkout"}`);

  const fence = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(root, "tmp") });
  const caller = { kind: "session", sessionId: "bot-1", sessionKind: "bot", bot: "luna" } as const;
  const run = (mode: "denied" | "allowed", command: string): Promise<FencedRunResult> =>
    fencedSpawner({ fence, userns: mode }).run({ command, cwd: project, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: join(root, "tmp"), PLAYWRIGHT_BROWSERS_PATH: join(pw, "browsers") }, timeoutMs: 90_000, who: { caller } });
  const text = (r: FencedRunResult): string => (r.kind === "refused" ? `refused to start: ${r.reason}` : r.kind === "exited" ? `exit ${r.code}: ${`${r.stdout}${r.stderr}`}` : "timed out").replace(/\s+/g, " ").trim();
  const probes: { name: string; command: string; works: RegExp | null; needs?: boolean }[] = [
    { name: "control: echo", command: "echo CONTROL-OK", works: /CONTROL-OK/ },
    { name: "unshare -Ur true", command: "unshare -Ur true && echo WORKS", works: /WORKS/ },
    { name: "unshare -Urm with a mount", command: "unshare -Urm sh -c 'mount -t tmpfs none /mnt && echo WORKS'", works: /WORKS/ },
    { name: "a nested bwrap (--unshare-user)", command: "/usr/bin/bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-pid true && echo WORKS", works: /WORKS/ },
    { name: "headless Chrome, its own sandbox", command: "google-chrome --headless=new --disable-gpu --disable-breakpad --user-data-dir=./chrome-a --dump-dom about:blank > chrome-a.out 2> chrome-a.err; echo \"html=$(grep -c '<html' chrome-a.out) \"$(grep -E 'FATAL|Failed|No usable sandbox|sandbox' chrome-a.err | head -2 | cut -c1-200)", works: /html=[1-9]/, needs: existsSync("/usr/bin/google-chrome") },
    { name: "headless Chrome, --no-sandbox", command: "google-chrome --headless=new --disable-gpu --disable-breakpad --no-sandbox --user-data-dir=./chrome-b --dump-dom about:blank > chrome-b.out 2> chrome-b.err; echo \"html=$(grep -c '<html' chrome-b.out) \"$(grep -E 'FATAL|Failed|No usable sandbox|sandbox' chrome-b.err | head -2 | cut -c1-200)", works: /html=[1-9]/, needs: existsSync("/usr/bin/google-chrome") },
    { name: "Playwright's Chromium, its own sandbox", command: "cd pw && PW_SANDBOX=1 node launch.js", works: /LAUNCHED/, needs: havePw },
    { name: "Playwright's Chromium, --no-sandbox", command: "cd pw && PW_SANDBOX=0 node launch.js", works: /LAUNCHED/, needs: havePw },
    { name: "rootless podman (podman unshare true)", command: "podman unshare true && echo WORKS", works: /WORKS/, needs: sh("command -v podman") !== "" },
    { name: "buildah (buildah unshare true)", command: "buildah unshare true && echo WORKS", works: /WORKS/, needs: sh("command -v buildah") !== "" },
    { name: "flatpak-builder --version, then a build step's user namespace", command: "flatpak-builder --version && unshare -Ur true && echo WORKS", works: /WORKS/, needs: sh("command -v flatpak-builder") !== "" },
    { name: "an Electron app's start (no display inside the fence: the error says how far it got)", command: `ELECTRON_ENABLE_LOGGING=1 '${electron}' --disable-gpu --user-data-dir=./el-a about:blank 2>&1 | head -8`, works: null, needs: electron !== undefined },
    { name: "an Electron app's start with --no-sandbox", command: `ELECTRON_ENABLE_LOGGING=1 '${electron}' --no-sandbox --disable-gpu --user-data-dir=./el-b about:blank 2>&1 | head -8`, works: null, needs: electron !== undefined },
  ];
  let unshareDefault = "", unshareAllowed = "";
  for (const p of probes) {
    if (p.needs === false) { say(`${p.name}: not tested (not installed here)`); continue; }
    const d = text(await run("denied", p.command));
    const a = text(await run("allowed", p.command));
    const verdict = (t: string): string => (p.works === null ? "see text" : p.works.test(t) ? "works" : "refused");
    say(`${p.name}: default ${verdict(d)} (${d.slice(0, 220)}) | allowed ${verdict(a)} (${a.slice(0, 220)})`);
    if (p.name === "control: echo" && (verdict(d) !== "works" || verdict(a) !== "works")) problems.push("the control command did not run");
    if (p.name === "unshare -Ur true") { unshareDefault = verdict(d); unshareAllowed = verdict(a); }
  }
  const takesFlag = /--disable-userns/.test(sh("bwrap --help 2>&1"));
  if (takesFlag && unshareAllowed === "works" && unshareDefault === "works") problems.push("`unshare -Ur true` still works under the default although bubblewrap has --disable-userns");
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (problems.length > 0) { say(`FAILED: ${problems.join("; ")}`); process.exit(1); }
say("done");
