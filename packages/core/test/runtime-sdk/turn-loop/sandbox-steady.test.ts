// A bot's sandbox is the same list whatever its own commands are doing. On Linux the agent runtime makes protected folders in a command's write roots while it runs
// (a server runs for hours), and the driver opens a new runtime when the list changed, which ends that server. Drawn as the daemon draws it, on a real home.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "../../../src/bots/paths";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { canonicalSandbox, sandboxChangeSummary } from "../../../src/runtime-sdk/turn-loop/driver";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function world() {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "moss-steady-")));
  temps.push(userHome);
  const mossHome = join(userHome, ".moss"), paths = botPaths(mossHome, "alpha");
  for (const d of [paths.scratch, join(paths.root, "memory"), join(paths.root, "instructions"), join(mossHome, "bots", "luna", "memory"), join(mossHome, "plugins", "weather"), join(userHome, "Documents")]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ os: "linux", home: userHome, mossHome, temp: join(userHome, "tmp-moss") });
  const draw = (level: "ask-risky" | "accept-edits" | "automatic") => botSandboxSettings(fence.forCaller({ kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" }).policy(), { mossHome, userHome, level, os: "linux", ownFolders: [paths.scratch, paths.root], pathFolders: [] });
  return { userHome, mossHome, paths, draw };
}

describe.skipIf(process.platform === "win32")("a bot's sandbox on Linux while its commands run", () => {
  for (const level of ["ask-risky", "accept-edits", "automatic"] as const) test(`at ${level}: the folders the runtime makes in its write roots change nothing in the list, there or gone again`, () => {
    const w = world(), before = w.draw(level);
    // A session that works in the person's home makes them there, and another bot's command in that bot's folders: this bot's list is drawn from both.
    const luna = botPaths(w.mossHome, "luna");
    const roots = [...new Set([...(before.filesystem?.allowWrite ?? []), w.paths.scratch, w.paths.root, luna.scratch, luna.root])].filter((r) => existsSync(r));
    expect(roots).toEqual(expect.arrayContaining([w.paths.scratch, w.paths.root, luna.root, join(w.mossHome, "plugins")]));
    const made = [...roots.map((r) => join(r, ".moss")), ...[".claude/agents", ".claude/commands", ".idea", ".vscode"].flatMap((n) => [join(w.paths.scratch, n), join(w.userHome, n)])];
    for (const d of made) mkdirSync(d, { recursive: true });
    const during = w.draw(level);
    expect([sandboxChangeSummary(JSON.stringify(before), during), canonicalSandbox(during) === canonicalSandbox(before)]).toEqual(["no difference seen", true]);
    for (const d of made) rmSync(d, { recursive: true });
    expect(canonicalSandbox(w.draw(level))).toBe(canonicalSandbox(before));
  });

  test("those folders of the person's own are no write root of a bot, and held by name, as before", () => {
    const w = world();
    for (const n of [".vscode", ".idea", ".claude"]) { mkdirSync(join(w.userHome, n)); writeFileSync(join(w.userHome, n, "settings.json"), "{}"); }
    const fs = w.draw("automatic").filesystem!;
    expect((fs.allowWrite ?? []).filter((r) => /\/\.(vscode|idea|claude)$/.test(r))).toEqual([]);
    expect(fs.denyWrite).toEqual(expect.arrayContaining(["/**/.vscode", "/**/.idea", "/**/.claude"]));
    expect(fs.allowWrite).toContain(join(w.userHome, "Documents"));
  });

  test("a `.moss` that is really in the bot's folder or among the plugins is denied, as every other plugin is", () => {
    const w = world();
    for (const d of [w.paths.root, join(w.mossHome, "plugins")]) { mkdirSync(join(d, ".moss")); writeFileSync(join(d, ".moss", "settings.json"), "{}"); }
    const denied = w.draw("ask-risky").filesystem?.denyWrite ?? [];
    expect(denied).toEqual(expect.arrayContaining([join(w.paths.root, ".moss"), join(w.mossHome, "plugins", ".moss"), join(w.mossHome, "plugins", "weather")]));
    expect(readFileSync(join(w.paths.root, ".moss", "settings.json"), "utf8")).toBe("{}");
  });
});
