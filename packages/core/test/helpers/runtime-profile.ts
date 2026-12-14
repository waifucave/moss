// TEST HELPER (lane XC, for lane FS's unmount rows): the agent runtime's own Seatbelt profile for a MOSS bot's shell, as
// a command of that bot meets it, written to a file for `sandbox-exec -f`. Never product code.
//
//   writeRuntimeBotProfile({ mossHome, scratch, home, out }) -> out
//   bun packages/core/test/helpers/runtime-profile.ts <scratch> <home> <mossHome> <out>     (prints the path)
//
// What it draws: the bot's settings exactly as the engine draws them (the fence's policy for that bot,
// `botSandboxSettings` at "ask for risky actions", its scratch folder and bot folder as its own folders, its own
// scratch's `home/` left out of the read denies: condition 24), turned into the runtime's run inputs by the RUNTIME's
// own step (`buildHostSandboxRunInputs`: the glob denies to its regex form, their fixed folders, the read-deny entries) and rendered by the runtime's renderer
// (`@waifucave/clover-agent-runtime/testing`'s `buildSeatbeltProfile`, agent runtime 0.0.99), the network denied as a
// bot's always is. Two steps of the runtime's spawn are mirrored here, not imported (not exported): its read allows
// (`readAllowInput`: the plain `allowRead` entries, re-opening only inside the plain `allowReadWithin` ones) and the
// per-user temp folder. A real command also runs inside the runtime's own outer floor and the host's code protection;
// this is the profile part, which is what decides an unmount.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { buildHostSandboxRunInputs } from "@waifucave/clover-agent-runtime";
import { buildSeatbeltProfile } from "@waifucave/clover-agent-runtime/testing";
import type { Caller, Level } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { darwinUserTempDir } from "../../src/mount/engine-records";

/** The runtime's `plainReadAllows`: plain entries only (no glob), relative ones under `cwd`. */
const plainAllows = (xs: readonly string[] | undefined, cwd: string) =>
  (xs ?? []).filter((p) => p.length > 0 && !/[*?[\]{}]/.test(p)).map((p) => (isAbsolute(p) ? p : join(cwd, p)));

let ownTemp: string | undefined;
/** The fence's temp folder when a caller names none: one fresh folder in this process's temp root (made on first use), never the machine's
 *  `/tmp`, so a drawing never lists whatever else lies there, and never a folder that holds a row's home or MOSS home. */
function ownTempFolder(): string { return (ownTemp ??= realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "moss-profile-temp-")))); }

/** The bot's settings as the engine draws them for its runtime (the fence's policy, `botSandboxSettings`, then
 *  its own `home/` read statically: condition 24): what the driver hands the runtime as its `sandbox`. */
export function runtimeBotSettings(o: { mossHome: string; scratch: string; home: string; bot?: string; level?: Level; temp?: string }) {
  const bot = o.bot ?? (o.scratch.split("/").filter((s) => s !== "").pop() ?? "luna");
  const caller: Caller = { kind: "session", sessionId: `b_${bot}`, sessionKind: "bot", bot };
  const fence = new MossFence({ os: "macos", home: o.home, mossHome: o.mossHome, temp: o.temp ?? ownTempFolder() });
  const drawn = botSandboxSettings(fence.forCaller(caller).policy(), {
    mossHome: fence.mossHome, userHome: fence.home, level: o.level ?? "ask-risky", os: "macos",
    ownFolders: [o.scratch, join(o.mossHome, "bots", bot)],
  });
  return { ...drawn, filesystem: { ...(drawn.filesystem ?? {}) } };
}

/** `temp`: the fence's temp folder, a write root (default: a folder of the helper's own, see `ownTempFolder`). `level`: the autonomy level the settings are drawn at (default "ask-risky"). `extraWrite` and `unixSocketRoots`: what a per-command sandbox adds to the session's settings (the socket disk's root is both,
 *  as `fence/socket-disk/hook.ts` hands it to the runtime: appended to `filesystem.allowWrite`, and named in `unixSocketRoots`). */
export function writeRuntimeBotProfile(o: { mossHome: string; scratch: string; home: string; out: string; bot?: string; level?: Level; extraWrite?: readonly string[]; unixSocketRoots?: readonly string[]; allowWriteWithin?: readonly string[]; temp?: string }): string {
  const base = runtimeBotSettings(o);
  const settings = { ...base, filesystem: { ...base.filesystem, allowWrite: [...(base.filesystem.allowWrite ?? []), ...(o.extraWrite ?? [])] } };
  const fs = settings.filesystem;
  const inputs = buildHostSandboxRunInputs({ cwd: o.scratch, env: {}, settings: settings as never, writableRoots: fs.allowWrite ?? [], home: o.home });
  const allows = plainAllows(settings.filesystem.allowRead, o.scratch);
  const temp = darwinUserTempDir();
  const profile = buildSeatbeltProfile({
    // As a session's runtime computes them (`production-wiring.ts`, `sandboxFromHost`): every plain read deny of the
    // host's own inline sandbox is one an allow may sit in.
    ...(allows.length > 0 ? { allowReadPaths: allows, firmDenyReadPaths: [], allowReadWithin: plainAllows(settings.filesystem.denyRead, o.scratch) } : {}),
    cwd: inputs.cwd,
    writableRoots: inputs.writableRoots,
    ...(inputs.denyWritePaths ? { denyWritePaths: inputs.denyWritePaths } : {}),
    ...(inputs.denyReadPaths ? { denyReadPaths: inputs.denyReadPaths } : {}),
    ...(inputs.denyWriteRegexes ? { denyWriteRegexes: inputs.denyWriteRegexes } : {}),
    ...(inputs.denyReadRegexes ? { denyReadRegexes: inputs.denyReadRegexes } : {}),
    ...(inputs.denyWriteGlobFixedPrefixes ? { denyWriteGlobFixedPrefixes: inputs.denyWriteGlobFixedPrefixes } : {}),
    ...(inputs.denyReadGlobFixedPrefixes ? { denyReadGlobFixedPrefixes: inputs.denyReadGlobFixedPrefixes } : {}),
    ...(inputs.denyReadGlobEntries ? { denyReadGlobEntries: inputs.denyReadGlobEntries } : {}),
    allowNetwork: false,
    ...(o.allowWriteWithin !== undefined && o.allowWriteWithin.length > 0 ? { allowWriteWithin: [...o.allowWriteWithin] } : {}),
    ...(o.unixSocketRoots !== undefined && o.unixSocketRoots.length > 0 ? { unixSocketRoots: [...o.unixSocketRoots] } : {}),
    ...(temp !== undefined ? { darwinUserTempDir: temp } : {}),
    home: o.home,
  });
  mkdirSync(dirname(o.out), { recursive: true });
  writeFileSync(o.out, profile);
  return o.out;
}

if (import.meta.main) {
  const [scratch, home, mossHome, out] = process.argv.slice(2);
  if (!scratch || !home || !mossHome || !out) {
    process.stderr.write("usage: bun packages/core/test/helpers/runtime-profile.ts <scratch> <home> <mossHome> <out>\n");
    process.exit(2);
  }
  console.log(writeRuntimeBotProfile({ scratch, home, mossHome, out }));
}
