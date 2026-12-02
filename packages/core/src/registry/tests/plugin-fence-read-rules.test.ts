// The person's read rules hold for the programs plugins start under the Seatbelt fence (macOS): a place a plugin was
// GIVEN (a picked folder) is still refused where a rule names it, a pattern too, and after the rule is written (the next
// process). Real `sandbox-exec`; dummy files only. Elsewhere no plugin process is fenced (the engine says so).
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { darwinDescribe } from "../../../test/helpers/darwin-only";
import { personReadRules } from "../../fence/person-reads";
import { fencedCommand, pluginFenceProfile, setPluginFenceReadDenies, toolFence } from "../plugin-fence";
import { ensurePluginRunFiles } from "../plugin-run";

const temps: string[] = [];
const temp = (prefix: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
afterEach(() => setPluginFenceReadDenies(undefined));

test("the profile ends with the person's read denies, in the path and pattern dialect, and has none without rules", () => {
  const base = { mossHome: "/c", userHome: "/Users/u", read: ["/Users/u/plugin"], write: [], exec: "any" as const };
  expect(pluginFenceProfile(base)).not.toContain("notes");
  setPluginFenceReadDenies(() => ["/Users/u/notes", "/**/.env"]);
  const p = pluginFenceProfile(base);
  const lines = p.trim().split("\n");
  expect(lines.at(-1)).toContain('(subpath "/Users/u/notes")');
  expect(lines.at(-1)).toContain("regex");
  expect(pluginFenceProfile({ ...base, denyRead: ["/Users/u/own"] })).toContain('(subpath "/Users/u/own")');
  setPluginFenceReadDenies(() => { throw new Error("x"); });
  expect(pluginFenceProfile(base)).not.toContain("notes");
});

darwinDescribe("a plugin's process under real Seatbelt", () => {
  test("a folder it was given is read except the place a rule names (a file, a folder, a pattern); a rule written later binds the next process", () => {
    const home = temp("moss-pfr-");
    const userHome = temp("moss-pfr-user-");
    const given = join(userHome, "given");
    mkdirSync(join(given, "private"), { recursive: true });
    writeFileSync(join(given, "open.txt"), "OPEN");
    writeFileSync(join(given, "diary.txt"), "SECRET");
    writeFileSync(join(given, "private", "a.txt"), "SECRET");
    writeFileSync(join(given, ".env"), "SECRET");
    const files = ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home });
    const root = join(home, "plugins", "tarot");
    mkdirSync(root, { recursive: true });
    const run = (script: string) => {
      const { fence } = toolFence({ files, shared: [], pluginRoot: root, pluginId: "tarot", userHome, name: "test-tarot", picked: { read: [given], write: [] } });
      return Bun.spawnSync(fencedCommand(["/bin/sh", "-c", script], fence), { stdout: "pipe", stderr: "pipe" }).stdout.toString().trim();
    };
    const probe = ["open.txt", "diary.txt", "private/a.txt", ".env"].map((n) => `cat ${JSON.stringify(join(given, n))} >/dev/null 2>&1 && echo ${n}=read || echo ${n}=denied`).join("; ");
    // No rules: everything it was given reads.
    expect(run(probe).split("\n")).toEqual(["open.txt=read", "diary.txt=read", "private/a.txt=read", ".env=read"]);
    const rules = personReadRules({ user: [`Read(//${join(given, "diary.txt")})`, `Read(//${join(given, "private")}/**)`, "Read(**/.env)"], userHome, sdkHome: join(home, "sdk"), os: "macos" });
    setPluginFenceReadDenies(() => rules.denyRead);
    const out = run(probe);
    console.log(`evidence: a plugin's process, a picked folder, three rules -> ${JSON.stringify(out.replace(/\n/g, " "))}`);
    expect(out.split("\n")).toEqual(["open.txt=read", "diary.txt=denied", "private/a.txt=denied", ".env=denied"]);
    // The rule taken away: the next process reads again.
    setPluginFenceReadDenies(() => []);
    expect(run(probe).split("\n")).toEqual(["open.txt=read", "diary.txt=read", "private/a.txt=read", ".env=read"]);
  });
});
