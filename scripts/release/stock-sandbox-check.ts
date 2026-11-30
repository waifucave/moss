// The bot sandbox on a STOCK Ubuntu: unprivileged user namespaces restricted by AppArmor (`kernel.apparmor_restrict_unprivileged_userns=1`),
// the debs installed, an ordinary user (lane MQ, mq-15). CI lifts that restriction on every other Linux job; this one never does, so the
// sandbox is proven under the settings a person's Ubuntu really has. Run by the `stock ubuntu sandbox` job (.github/workflows/ci.yml) after
// it installed both debs and asserted the sysctl is 1; the job asserts it is still 1 after.
//
//   bun scripts/release/stock-sandbox-check.ts
//
// What it does, on a disposable runner only (GITHUB_ACTIONS), as a user that is not root:
//   1. the facts, as `stock-sandbox:` lines: the release, the sysctl, which bwrap there is and who owns it, which AppArmor profiles name bwrap
//      or MOSS and whether they are loaded;
//   2. a bare bubblewrap, with the arguments the engine's probe uses (`fence/fenced-process.ts`), and its own error text on a refusal;
//   3. a command through the engine's own fence (`fencedSpawner` over `MossFence`, the door a bot's and a peer's Bash take, which runs
//      `/usr/bin/bwrap`, the same binary the agent runtime's sandbox runs): it runs; it writes its own folder; it can't write outside
//      it; a held name (a repo's `.git/hooks`) is refused. Each refusal is paired with the same command run OUTSIDE the fence, which
//      succeeds, so a refusal is the fence's and not a missing folder or a permission.
// Exit 0 when every row holds, 1 otherwise (the failing row says what it saw).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../packages/core/src/fence/fence";
import { fencedSpawner } from "../../packages/core/src/fence/fenced-process";
import type { FencedRunResult } from "../../packages/core/src/fence/spawn";

const say = (line: string): void => console.log(`stock-sandbox: ${line}`);
const sh = (cmd: string): string => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: 20_000 });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
};

if (process.platform !== "linux") { say("not Linux"); process.exit(2); }
if (process.env.GITHUB_ACTIONS !== "true") { say("runs on a disposable GitHub runner only"); process.exit(2); }
if (process.getuid?.() === 0) { say("must run as an ordinary user, not root"); process.exit(2); }

const problems: string[] = [];
const row = (name: string, ok: boolean, saw: string): void => {
  say(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${saw}`}`);
  if (!ok) problems.push(`${name}: ${saw}`);
};

// 1. The facts.
const sysctl = sh("sysctl -n kernel.apparmor_restrict_unprivileged_userns");
say(`release: ${sh("lsb_release -ds")}; kernel ${sh("uname -r")}; user ${sh("id -un")} (uid ${process.getuid?.()})`);
say(`kernel.apparmor_restrict_unprivileged_userns = ${sysctl}`);
say(`bwrap: ${sh("command -v bwrap")} ${sh("bwrap --version")}; package ${sh("dpkg -S /usr/bin/bwrap 2>&1 | head -1")}`);
say(`profiles on disk naming bwrap or MOSS: ${sh("grep -lE 'bwrap|moss' /etc/apparmor.d/* 2>/dev/null | tr '\\n' ' '") || "none"}`);
say(`aa-status lines naming bwrap or MOSS: ${sh("sudo aa-status 2>&1 | grep -iE 'bwrap|moss' | tr '\\n' ';'") || "none"}`);
row("the restriction is on (this job never lifts it)", sysctl === "1", `sysctl is ${JSON.stringify(sysctl)}`);

// 2. A bare bubblewrap, as the engine's probe runs it.
const bare = spawnSync("/usr/bin/bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"], { encoding: "utf8", timeout: 20_000 });
row("a bare bwrap makes its namespaces", bare.status === 0, `exit ${bare.status}: ${(bare.stderr || bare.error?.message || "").trim().slice(0, 300)}`);

// 3. The engine's own fence.
const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-stock-sandbox-")));
try {
  const home = join(root, "home");
  const project = join(home, "project");
  const outside = join(root, "outside");
  for (const d of [join(home, ".moss"), project, join(project, ".git", "hooks"), outside, join(root, "tmp")]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(root, "tmp") });
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home };
  const run = (command: string): Promise<FencedRunResult> =>
    fencedSpawner({ fence }).run({ command, cwd: project, env, timeoutMs: 60_000, who: { caller: { kind: "session", sessionId: "stock-1", sessionKind: "coding" } } });
  const text = (r: FencedRunResult): string => (r.kind === "refused" ? `refused: ${r.reason}` : `exit ${r.kind === "exited" ? r.code : "timeout"}: ${r.stdout}${r.stderr}`.trim().slice(0, 400));
  const code = (r: FencedRunResult): number => (r.kind === "exited" ? r.code : -1);

  const ran = await run("echo ran-in-the-sandbox");
  row("a command runs", code(ran) === 0 && ran.kind === "exited" && ran.stdout.includes("ran-in-the-sandbox"), text(ran));

  const inside = await run("echo mine > inside.txt && cat inside.txt");
  row("it writes its own folder", code(inside) === 0 && existsSync(join(project, "inside.txt")), text(inside));

  const out = join(outside, "escaped.txt");
  const outRun = await run(`echo no > '${out}'`);
  row("it can't write outside its folder", code(outRun) !== 0 && !existsSync(out), `${text(outRun)}; file exists: ${existsSync(out)}`);
  const outControl = sh(`echo yes > '${out}' && echo wrote`);
  row("(control) the same write outside the fence works", outControl.includes("wrote") && existsSync(out), outControl);

  const held = join(project, ".git", "hooks", "pre-commit");
  const heldRun = await run(`echo '#!/bin/sh' > '${held}'`);
  row("a held name is refused (a repo's .git/hooks)", code(heldRun) !== 0 && !existsSync(held), `${text(heldRun)}; file exists: ${existsSync(held)}`);
  const heldControl = sh(`echo '#!/bin/sh' > '${held}' && echo wrote`);
  row("(control) the same write outside the fence works", heldControl.includes("wrote") && existsSync(held), heldControl);
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (problems.length > 0) {
  say(`FAILED (${problems.length}): ${problems.join(" | ")}`);
  process.exit(1);
}
say("every row holds");
