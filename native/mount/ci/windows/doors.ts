// CI only (lane WM's Windows rows): the product's WinFsp doors driven as the CLI and the fence drive them
// (packages/core/src/fence/win-winfsp.ts), on a GitHub Windows runner. One JSON line on stdout.
//   bun doors.js setup  --pool <dir> --owner <SID> --helper <moss-mount.exe>   (elevated: `sandbox setup`'s step)
//   bun doors.js remove --pool <dir> --owner <SID>                              (elevated: `sandbox remove`'s step)
//   bun doors.js gate   --pool <dir> --owner <SID> --helper <moss-mount.exe>    (the person: the fence's check, with its repair)
import { makeWinfspCheck, winfspCliStep, winfspGateNow, winfspGroupSid, winfspLiveFolders, winfspRepairTaskName } from "../../../../packages/core/src/fence/win-winfsp.ts";

const arg = (k: string): string | null => { const i = process.argv.indexOf(k); return i < 0 ? null : process.argv[i + 1] ?? null; };
const mode = process.argv[2];
const pool = arg("--pool")!;
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
let spawned = 0;
const run = async (argv: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string }> => {
  spawned++;
  const p = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const timer = timeoutMs === undefined ? null : setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  if (timer !== null) clearTimeout(timer);
  return { code, out: o + e };
};

if (mode === "setup" || mode === "remove") {
  const r = await winfspCliStep(mode === "setup" ? "add" : "remove", { run, poolDir: pool, ownerSid: arg("--owner")!, systemRoot });
  console.log(JSON.stringify(r));
} else if (mode === "gate") {
  const group = await winfspGroupSid(run);
  const owner = arg("--owner");
  // `--member <account>:<SID>` (any number): the sandbox accounts whose tokens are judged.
  const members = process.argv.flatMap((a, i) => (a === "--member" && process.argv[i + 1]?.includes(":") ? [{ name: process.argv[i + 1]!.split(":")[0]!, sid: process.argv[i + 1]!.split(":")[1]! }] : []));
  let look: { out: string; repaired: boolean } | null = null;
  const check = makeWinfspCheck({
    exec: async (argv, o) => { const r = await run(argv, o?.timeoutMs); return { code: r.code, stdout: r.out }; },
    helper: arg("--helper"), groupSid: () => group, members: () => members, systemRoot,
    repair: owner === null ? null : async () => (await run(["schtasks", "/Run", "/TN", winfspRepairTaskName(owner)])).code === 0,
    onLook: (w) => { look = w; },
  });
  // As the fence calls it with the block on (the build keeps it off: `enabled` is passed here).
  const answer = await winfspGateNow(check, true);
  const seen = look as { out: string; repaired: boolean } | null;
  console.log(JSON.stringify({ answer, repaired: seen?.repaired ?? false, liveFolders: seen === null ? null : winfspLiveFolders(seen.out).why, processesStarted: spawned }));
} else {
  console.log(JSON.stringify({ error: `unknown mode ${mode}` }));
  process.exit(2);
}
