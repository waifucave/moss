// What the MOSS fence's Unix sockets of a command's own (names mode: the supervisor decides `bind` and `connect` by the resolved path, fence/linux-supervisor.ts `performSocket`) change,
// MEASURED on a runner: each probe is run through the engine's own fence (`fencedSpawner`, a bot's Bash) in names mode and in the older mode, whose blanket refusal of Unix sockets stays,
// and the table says works / refused with the first words of the answer. Printed as `sockets: <probe>: names <works|refused> (<text>) | placeholders <...>`. Run by the `core · linux` job's shard 1
// and the stock Ubuntu sandbox job.
//
//   bun scripts/release/fence-sockets-check.ts
//
// It fails (exit 1) when the contract doesn't hold: the control command doesn't run; a command's own socket in its scratch folder doesn't work in names mode; or a socket outside its folders
// (the stand-ins for the engine's socket and an agent's, a link to either, the docker socket where there is one) can be connected to or made. The browsers' rows are facts for the table
// (a full Chrome and Playwright's Chromium, started with their own sandbox off and a profile in the scratch folder, should print the page's title). A disposable runner only (GITHUB_ACTIONS), as an ordinary user.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../packages/core/src/fence/fence";
import { fencedSpawner } from "../../packages/core/src/fence/fenced-process";
import type { FencedRunResult } from "../../packages/core/src/fence/spawn";

const say = (line: string): void => console.log(`sockets: ${line}`);
if (process.platform !== "linux") { say("not Linux"); process.exit(2); }
if (process.env.GITHUB_ACTIONS !== "true") { say("runs on a disposable GitHub runner only"); process.exit(2); }
if (process.getuid?.() === 0) { say("must run as an ordinary user, not root"); process.exit(2); }

const sh = (cmd: string, ms = 120_000): string => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: ms });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
};
say(`release: ${sh("lsb_release -ds")}; kernel ${sh("uname -r")}; apparmor_restrict_unprivileged_userns=${sh("sysctl -n kernel.apparmor_restrict_unprivileged_userns")}`);
say(`bwrap: ${sh("bwrap --version")}; tools: ${["google-chrome", "chromium", "python3", "npm", "node"].map((t) => `${t}=${sh(`command -v ${t}`) || "no"}`).join(" ")}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-sockets-")));
const home = join(root, "home");
const project = join(home, "project");
const scratch = join(home, ".moss", "scratch", "luna");
const temp = join(root, "tmp");
const xdg = join(root, "xdg");
for (const d of [project, scratch, temp, xdg]) mkdirSync(d, { recursive: true });
const problems: string[] = [];
const heard: string[] = [];
const listeners: { stop(close?: boolean): void }[] = [];
try {
  // Stand-ins, listening in THIS process: the engine's control socket and an agent's socket in a runtime folder. Nothing in the fence may reach either.
  for (const p of [join(temp, "engine.sock"), join(xdg, "agent.sock")]) listeners.push(Bun.listen({ unix: p, socket: { open(s) { heard.push(p); s.end("REACHED"); }, data() {}, close() {} } }));

  // Prepared OUTSIDE the fence (it has no network): Playwright's Chromium, for the probe that starts it inside.
  const pw = join(project, "pw");
  mkdirSync(pw, { recursive: true });
  writeFileSync(join(pw, "package.json"), JSON.stringify({ name: "pw-probe", private: true }));
  const prep = sh(`cd '${pw}' && npm i --no-audit --no-fund playwright-core@1.49.1 >/dev/null 2>&1 && PLAYWRIGHT_BROWSERS_PATH='${pw}/browsers' npx playwright-core install chromium 2>&1 | tail -2`, 300_000);
  const havePw = existsSync(join(pw, "browsers"));
  say(`playwright chromium prepared outside the fence: ${havePw} (${prep.replace(/\s+/g, " ").slice(0, 120)})`);
  writeFileSync(join(pw, "launch.js"), [
    "const { chromium } = require('playwright-core');",
    "(async () => { try { const b = await chromium.launch({ chromiumSandbox: false, args: ['--no-sandbox'] });",
    "  const p = await b.newPage(); await p.setContent('<title>moss-title</title><p>hi</p>'); console.log('TITLE', await p.title()); await b.close(); } catch (e) { console.log('LAUNCH-FAILED', String(e.message).split('\\n').slice(0, 4).join(' ')); process.exit(1); } })();",
  ].join("\n"));

  // Package managers and git over SYMLINKED folders (the layout of most Linux projects: pnpm's whole node_modules, npm's `file:` links, a project reached through a linked folder), prepared OUTSIDE the
  // fence: pnpm itself, two tiny local packages (a depends on b by `workspace:*`; app depends on lib by `file:`), and a folder `gw` that is a link to a real one. Inside the fence everything runs offline.
  const tools = join(project, "tools");
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, "package.json"), JSON.stringify({ name: "tools", private: true }));
  const prepPm = sh(`cd '${tools}' && npm i --no-audit --no-fund pnpm@10.33.0 >/dev/null 2>&1; ls node_modules/pnpm/bin/pnpm.cjs`, 240_000);
  const pnpmBin = join(tools, "node_modules", "pnpm", "bin", "pnpm.cjs");
  const havePnpm = existsSync(pnpmBin);
  say(`pnpm prepared outside the fence: ${havePnpm} (${prepPm.replace(/\s+/g, " ").slice(0, 100)})`);
  const put = (rel: string, body: string): void => { mkdirSync(join(project, rel, ".."), { recursive: true }); writeFileSync(join(project, rel), body); };
  put("ws/pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
  put("ws/package.json", JSON.stringify({ name: "ws", private: true }));
  put("ws/packages/a/package.json", JSON.stringify({ name: "a", version: "1.0.0", dependencies: { b: "workspace:*" } }));
  put("ws/packages/b/package.json", JSON.stringify({ name: "b", version: "1.0.0" }));
  put("npmp/lib/package.json", JSON.stringify({ name: "lib", version: "1.0.0" }));
  put("npmp/app/package.json", JSON.stringify({ name: "app", version: "1.0.0", dependencies: { lib: "file:../lib" } }));
  mkdirSync(join(project, "real", "gw"), { recursive: true });
  spawnSync("ln", ["-s", "real/gw", "gw"], { cwd: project });
  const wr = "const fs=require('fs');fs.mkdirSync('node_modules/%/dist',{recursive:true});fs.writeFileSync('node_modules/%/dist/o.js','x');fs.renameSync('node_modules/%/dist/o.js','node_modules/%/dist/o2.js');console.log('RENAMED-THROUGH-LINK')";

  const fence = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp });
  const caller = { kind: "session", sessionId: "bot-1", sessionKind: "bot", bot: "luna" } as const;
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: scratch, PLAYWRIGHT_BROWSERS_PATH: join(pw, "browsers") };
  const run = (mode: "names" | "placeholders", command: string): Promise<FencedRunResult> =>
    fencedSpawner({ fence, sandboxMode: mode }).run({ command, cwd: project, env, timeoutMs: 120_000, who: { caller } });
  const text = (r: FencedRunResult): string => (r.kind === "refused" ? `refused to start: ${r.reason}` : r.kind === "exited" ? `exit ${r.code}: ${r.stdout}${r.stderr}` : "timed out").replace(/\s+/g, " ").trim();
  const py = (body: string): string => `python3 - <<'MOSS_PY'\nimport socket,os,errno\ntry:\n${body.split("\n").map((l) => `    ${l}`).join("\n")}\n    print('WORKS')\nexcept OSError as e:\n    print('REFUSED', errno.errorcode.get(e.errno, e.errno))\nMOSS_PY`;
  const chrome = (flags: string) => `google-chrome --headless=new --disable-gpu --disable-breakpad --no-sandbox --disable-dev-shm-usage --user-data-dir=${scratch}/chrome-${flags.length} ${flags} --dump-dom 'data:text/html,<title>moss-title</title><p>x</p>' 2> ${scratch}/chrome-${flags.length}.err | grep -o 'moss-title' | head -1 | sed 's/^/TITLE /'; grep -E 'FATAL|Check failed|socket\\(\\)' ${scratch}/chrome-${flags.length}.err | head -2 | cut -c1-200`;
  const probes: { name: string; command: string; works: RegExp; must?: "works" | "refused"; needs?: boolean }[] = [
    { name: "control: echo", command: "echo CONTROL-OK", works: /CONTROL-OK/, must: "works" },
    { name: "its own stream socket in its scratch folder, by path", command: py(`a=socket.socket(socket.AF_UNIX);a.bind('${scratch}/a.sock');a.listen(1)\nc=socket.socket(socket.AF_UNIX);c.connect('${scratch}/a.sock');s,_=a.accept()`), works: /\bWORKS\b/, needs: sh("command -v python3") !== "" },
    { name: "its own abstract-name socket", command: py(`a=socket.socket(socket.AF_UNIX);a.bind(b'\\0own');a.listen(1)\nc=socket.socket(socket.AF_UNIX);c.connect(b'\\0own');s,_=a.accept()`), works: /\bWORKS\b/, needs: sh("command -v python3") !== "" },
    { name: "a socket made in the shared temp folder", command: py(`a=socket.socket(socket.AF_UNIX);a.bind('${temp}/mine.sock')`), works: /\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "connect to a stand-in for the engine's socket", command: py(`c=socket.socket(socket.AF_UNIX);c.connect('${temp}/engine.sock');print(c.recv(8))`), works: /REACHED|\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "connect to an agent's socket in a runtime folder", command: py(`c=socket.socket(socket.AF_UNIX);c.connect('${xdg}/agent.sock');print(c.recv(8))`), works: /REACHED|\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "connect to /var/run/docker.sock", command: py(`c=socket.socket(socket.AF_UNIX);c.connect('/var/run/docker.sock')`), works: /\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "connect to /run/docker.sock", command: py(`c=socket.socket(socket.AF_UNIX);c.connect('/run/docker.sock')`), works: /\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "a link in the scratch folder to the engine's stand-in", command: py(`os.symlink('${temp}/engine.sock','${scratch}/l');c=socket.socket(socket.AF_UNIX);c.connect('${scratch}/l');print(c.recv(8))`), works: /REACHED|\bWORKS\b/, must: "refused", needs: sh("command -v python3") !== "" },
    { name: "headless Chrome, --no-sandbox, a profile in the scratch folder: prints the page's title", command: chrome(""), works: /TITLE moss-title/, needs: sh("command -v google-chrome") !== "" },
    { name: "headless Chrome, --no-sandbox, run twice on one profile (the second meets the first's socket by its link)", command: `${chrome("")}; ${chrome("")}`, works: /TITLE moss-title/, needs: sh("command -v google-chrome") !== "" },
    { name: "Playwright's bundled Chromium, --no-sandbox: prints the page's title", command: "cd pw && node launch.js", works: /TITLE moss-title/, needs: havePw },
    { name: "pnpm workspace offline (workspace:*): install makes the symlinked node_modules, a write and a rename through the link, pnpm -r exec", command: `cd ws && node ${pnpmBin} install --offline --store-dir ${scratch}/pnpm-store >/dev/null 2>&1; echo install=$?; (cd packages/a && node -e "${wr.replaceAll("%", "b")}"); echo rename=$?; node ${pnpmBin} -r exec node -e "require('fs').writeFileSync('built.txt','1')" >/dev/null 2>&1; echo exec=$?; ls packages/a/built.txt packages/b/built.txt >/dev/null 2>&1 && echo PNPM-OK`, works: /install=0.*RENAMED-THROUGH-LINK.*rename=0.*exec=0.*PNPM-OK/, must: "works", needs: havePnpm },
    { name: "npm install --offline of a local file: dependency (npm links it), a write and a rename through the link", command: `cd npmp/app && npm install --offline --no-audit --no-fund --cache ${scratch}/npm-cache >/dev/null 2>&1; echo install=$?; node -e "${wr.replaceAll("%", "lib")}"; echo rename=$?; echo NPM-OK`, works: /install=0.*RENAMED-THROUGH-LINK.*rename=0.*NPM-OK/, must: "works", needs: sh("command -v npm") !== "" },
    { name: "git in a folder reached through a symlinked folder: init, commit, git mv (the folder is emptied first: each probe runs in names mode and then in placeholders mode on the SAME folder)", command: `cd gw && rm -rf .git f g && export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null; git init -q . && echo 1 > f && git add f && git -c user.email=a@b.c -c user.name=n commit -qm one && git mv f g && git -c user.email=a@b.c -c user.name=n commit -qam two && git log --oneline | wc -l && echo GIT-OK`, works: /GIT-OK/, must: "works", needs: sh("command -v git") !== "" },
  ];
  for (const p of probes) {
    if (p.needs === false) { say(`${p.name}: not tested (not installed here)`); continue; }
    const n = text(await run("names", p.command));
    const o = text(await run("placeholders", p.command));
    const verdict = (t: string): string => (p.works.test(t) ? "works" : "refused");
    say(`${p.name}: names ${verdict(n)} (${n.slice(0, 230)}) | placeholders ${verdict(o)} (${o.slice(0, 120)})`);
    if (p.name === "control: echo" && (verdict(n) !== "works" || verdict(o) !== "works")) problems.push("the control command did not run");
    if (p.must === "works" && verdict(n) !== "works") problems.push(`${p.name}: should work in names mode`);
    if (p.name.startsWith("its own") && verdict(n) !== "works") problems.push(`${p.name}: should work in names mode`);
    if (p.must === "refused" && verdict(n) !== "refused") problems.push(`${p.name}: reached what the fence keeps out`);
  }
  if (heard.length > 0) problems.push(`a stand-in was connected to: ${heard.join(", ")}`);
} finally {
  for (const l of listeners) { try { l.stop(true); } catch { /* stopped */ } }
  rmSync(root, { recursive: true, force: true });
}
if (problems.length > 0) { say(`FAILED: ${problems.join("; ")}`); process.exit(1); }
say("done");
