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
//      Where the profile is the restricted one (bwrap may set its namespace up; what it starts has no capabilities), also: capability USE
//      inside is denied (mount, a network setting), the runtime sandbox's own path (the one a bot's Bash and a peer's command take) runs
//      the same rows, and what a nested namespace and common tools do inside is recorded;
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
import { peerFence, peerFolderDenies, type PeerWriteFolder } from "../../packages/core/src/fence/peer-floor";
import { peerFolderSpawnerLinux } from "../../packages/core/src/fence/peer-folder-linux";
import type { FencedRun, FencedRunResult } from "../../packages/core/src/fence/spawn";

const say = (line: string): void => console.log(`stock-sandbox: ${line}`);
const sh = (cmd: string): string => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: 20_000 });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
};

if (process.platform !== "linux") { say("not Linux"); process.exit(2); }
if (process.env.GITHUB_ACTIONS !== "true") { say("runs on a disposable GitHub runner only"); process.exit(2); }
if (process.getuid?.() === 0) { say("must run as an ordinary user, not root"); process.exit(2); }

const problems: string[] = [];
const info = (name: string, text: string): void => say(`info ${name}: ${text.replace(/\s+/g, " ").trim().slice(0, 500)}`);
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

// The restricted shape: Ubuntu's own (bwrap + unpriv_bwrap) or MOSS's copy of it (moss-bwrap + moss-unpriv-bwrap), never anything looser.
const loadedProfiles = sh("sudo aa-status 2>&1 | grep -E '^   (moss-)?(unpriv[-_])?bwrap$' | tr -d ' ' | tr '\\n' ' '");
const padded = ` ${loadedProfiles} `;
const restrictedPair = (padded.includes(" moss-bwrap ") && padded.includes(" moss-unpriv-bwrap ")) || (padded.includes(" bwrap ") && padded.includes(" unpriv_bwrap "));
row("the profile for bwrap is the restricted pair (the namespace's setup, then a child without capabilities)", restrictedPair, `loaded: ${loadedProfiles || "none"}`);

// What we no longer give away. Inside the sandbox, a program may make a user namespace of its own, but can't map a user into it or use a
// capability in it: AppArmor denies the use (`apparmor="DENIED" operation="capable"`, profile moss-unpriv-bwrap or Ubuntu's unpriv_bwrap),
// while the capability MASK a process reads still looks full (CapEff 000001ffffffffff, recorded below). Under the old shape that left bwrap
// unconfined, the same commands succeeded (measured once on the 24.04 runner: userns-mount-allowed, userns-net-allowed, a nested bubblewrap
// exit 0). The negative row: neither a mount nor a network setting inside a namespace made from inside the sandbox works.
const neg = spawnSync("/usr/bin/bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "--tmpfs", "/mnt",
  "sh", "-c", 'unshare -U -r -m sh -c "mount -t tmpfs none /mnt && echo userns-mount-allowed || echo userns-mount-denied" 2>&1 | tail -2; unshare -U -r -n sh -c "ip link set lo up && echo userns-net-allowed || echo userns-net-denied" 2>&1 | tail -2; unshare -U -r sh -c "grep CapEff /proc/self/status" 2>&1 | tail -1'], { encoding: "utf8", timeout: 20_000 });
const negOut = `${neg.stdout ?? ""}${neg.stderr ?? ""}`;
row("(negative) inside, no mount or network setting in a namespace of its own, no capability used", !negOut.includes("allowed") && negOut.includes("Operation not permitted"), `exit ${neg.status}: ${negOut.replace(/\s+/g, " ").trim().slice(0, 400)}`);
info("what the sandbox's own program sees of its capabilities (the mask is full where the use is denied)", negOut);

// The stronger negative, with the kernel's own word: from inside the sandbox, a bubblewrap of its own with its own user and network namespace
// needs CAP_SYS_ADMIN in it. Allowed under the old unconfined shape (measured: "nested-net-ok", exit 0); refused here, and the kernel log
// says why: `apparmor="DENIED" operation="capable" profile="moss-unpriv-bwrap"` (Ubuntu's own: `unpriv_bwrap`), capname="sys_admin".
// (CAP_NET_ADMIN can't be shown the same way: the namespace is refused before anything in it could ask for it. `bwrap --cap-add` is accepted
// without privilege, but a mount and a link setting fail with EPERM under the old unconfined shape too, so that form proves nothing.)
sh("sudo dmesg -C");
let nestOut = "";
let denied = "";
// The kernel rate-limits these audit lines, so a first refusal right after others may not be logged: try again after a pause, up to four times.
for (let attempt = 0; attempt < 4 && !/capname="sys_admin"/.test(denied); attempt++) {
  if (attempt > 0) sh("sleep 6");
  const nest = spawnSync("/usr/bin/bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-pid", "sh", "-c",
    'bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-net sh -c "echo nested-net-ok"; echo "nested-exit=$?"'], { encoding: "utf8", timeout: 20_000 });
  nestOut = `${nest.stdout ?? ""}${nest.stderr ?? ""}`;
  denied = sh("sudo dmesg | grep 'apparmor=\"DENIED\"' | grep 'operation=\"capable\"' | grep -E 'profile=\"(moss-unpriv-bwrap|unpriv_bwrap)\"'");
}
row("(negative) a bubblewrap of its own inside, with its own user and network namespace, is refused", !nestOut.includes("nested-net-ok") && !nestOut.includes("nested-exit=0"), nestOut.replace(/\s+/g, " ").trim().slice(0, 300));
row("(negative) the kernel log shows that capability use denied by the child profile (capname sys_admin)", /capname="sys_admin"/.test(denied), `log: ${denied.replace(/\s+/g, " ").slice(0, 300) || "nothing"}`);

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

  // Nested namespaces and common tools inside the fence: recorded, not required (a refusal of a nested namespace is expected).
  const record = async (label: string, command: string): Promise<void> => info(label, text(await run(command)));
  await record("a nested user namespace (unshare -U true)", "unshare -U true && echo nested-userns-ok || echo nested-userns-refused");
  await record("a nested bubblewrap", "/usr/bin/bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user true && echo nested-bwrap-ok || echo nested-bwrap-refused");
  await record("common tools", 'for c in "git --version" "node --version" "npm --version" "python3 --version" "bun --version" "curl --version"; do $c >/dev/null 2>&1 && echo "ok: $c" || echo "missing or failed: $c"; done');
  if (existsSync("/usr/bin/google-chrome")) {
    await record("headless Chrome, its own sandbox", "google-chrome --headless=new --disable-gpu --disable-breakpad --user-data-dir=./chrome-a --dump-dom about:blank 2>&1 | tail -2");
    await record("headless Chrome, --no-sandbox", "google-chrome --headless=new --disable-gpu --disable-breakpad --no-sandbox --user-data-dir=./chrome-b --dump-dom about:blank 2>&1 | tail -2");
  }

  // The agent runtime's own sandbox: the path a bot's Bash normally takes, and the one the engine uses for another computer's command in its
  // folder (fence/peer-folder-linux.ts, the runtime's `./sandbox` entry). It runs /usr/bin/bwrap itself, with its own arguments.
  const peerRoot = join(root, "tmp", "peer-1");
  mkdirSync(peerRoot, { recursive: true });
  const mossHome = join(home, ".moss");
  const folder: PeerWriteFolder = { path: project, denyWrite: peerFolderDenies(project, { userHome: home, mossHome, os: "linux", pathFolders: [] }) };
  const peer = peerFence(fence, peerRoot, { userHome: home, mossHome, os: "linux" }, folder);
  const peerRun = (command: string): Promise<FencedRunResult> =>
    peerFolderSpawnerLinux({ fence: peer, root: peerRoot, folder }).run({ command, cwd: project, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: peerRoot }, timeoutMs: 60_000, who: { caller: { kind: "peer", device: "d_ci", computer: "CI" } } } as FencedRun);
  const rt = "the runtime's sandbox:";
  const pRan = await peerRun("echo ran-in-the-runtime-sandbox");
  row(`${rt} a command runs`, code(pRan) === 0 && pRan.kind === "exited" && pRan.stdout.includes("ran-in-the-runtime-sandbox"), text(pRan));
  const pInside = await peerRun("echo mine > runtime-inside.txt && cat runtime-inside.txt");
  row(`${rt} it writes its own folder`, code(pInside) === 0 && existsSync(join(project, "runtime-inside.txt")), text(pInside));
  const pOut = join(outside, "escaped-runtime.txt");
  const pOutRun = await peerRun(`echo no > '${pOut}'`);
  row(`${rt} it can't write outside its folder`, code(pOutRun) !== 0 && !existsSync(pOut), `${text(pOutRun)}; file exists: ${existsSync(pOut)}`);
  const pHeld = join(project, ".git", "hooks", "pre-commit-runtime");
  const pHeldRun = await peerRun(`echo '#!/bin/sh' > '${pHeld}'`);
  // The runtime holds the name before the run (a write is refused) or moves what a command made there aside at its end: either way it is not there.
  row(`${rt} a held name is refused (a repo's .git/hooks)`, !existsSync(pHeld), `${text(pHeldRun)}; file exists: ${existsSync(pHeld)}`);
  info("the runtime's held-name result", text(pHeldRun));
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (problems.length > 0) {
  say(`FAILED (${problems.length}): ${problems.join(" | ")}`);
  process.exit(1);
}
say("every row holds");
