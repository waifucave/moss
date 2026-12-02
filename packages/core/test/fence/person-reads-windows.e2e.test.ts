// The person's read rules as the RUNTIME's own rule matcher holds them, with nothing of MOSS's hook in front (the bot's file
// tools and shell on Windows go through this matcher with the `//C:\…` spelling `fence/person-reads.ts` gives): a `~/` literal,
// a fixed-prefix pattern and `**/.env` over a real turn of the embedded runtime. Runs on every system; on Windows it runs in
// `windows-fence.yml` ("Core · a bot session on the embedded runtime"), because the `tree` jobs run no embedded runtime.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type Options } from "@waifucave/clover-agent-sdk";
import { personReadRules } from "../../src/fence/person-reads";
import { embeddedSessionOptions } from "../../src/runtime-sdk/turn-loop/embedded-session";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

setDefaultTimeout(120_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const SECRET = "RUNTIME-RULEDOUT-5512";
const OPEN = "RUNTIME-OPEN-7740";
const q = JSON.stringify;
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${q(got.replace(/\s+/g, " ").slice(0, 200))}`);

describeWithEmbeddedRuntime("the runtime's own matcher holds the person's read rules (Windows spelling included)", (spawn) => {
  test("a `~/` literal, a fixed-prefix pattern and `**/.env`: the Read tool is refused for each ruled-out file by the runtime, and the open ones read", async () => {
    const userHome = realpathSync.native(mkdtempSync(join(tmpdir(), "br-rt-")));
    temps.push(userHome);
    const mossHome = join(userHome, ".moss");
    mkdirSync(mossHome, { recursive: true });
    const files: [string, string][] = [["notes/diary.txt", SECRET], ["notes2/a.txt", SECRET], ["notes2/b.md", OPEN], ["proj/deep/.env", SECRET], ["open/ok.txt", OPEN], ["open/.env", SECRET]];
    for (const [rel, text] of files) { mkdirSync(join(userHome, rel, ".."), { recursive: true }); writeFileSync(join(userHome, rel), text); }
    const rules = personReadRules({ user: ["Read(~/notes/diary.txt)", "Read(~/notes2/*.txt)", "Read(**/.env)"], userHome, sdkHome: join(mossHome, "sdk") });
    expect(rules.unmapped).toEqual([]);
    const readOf = async (path: string): Promise<string> => {
      const base = embeddedSessionOptions({ home: mossHome, spawn, readRules: () => rules }, { model: "winter-test/calls", cwd: userHome });
      const options: Options = { ...base, canUseTool: async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }), permissionMode: "default" };
      const seen: string[] = [];
      for await (const m of query({ prompt: `CALL Read ${q({ file_path: path })}`, options })) seen.push(JSON.stringify(m));
      return seen.join("\n");
    };
    for (const [path, want] of [
      [join(userHome, "notes", "diary.txt"), "denied"], [join(userHome, "notes2", "a.txt"), "denied"], [join(userHome, "proj", "deep", ".env"), "denied"], [join(userHome, "open", ".env"), "denied"],
      [join(userHome, "notes2", "b.md"), "read"], [join(userHome, "open", "ok.txt"), "read"],
    ] as const) {
      const out = await readOf(path);
      const denied = /Denied by permission rule[^"\\]*/.exec(out)?.[0];
      evidence(`the runtime's Read of ${path.slice(userHome.length)}`, out.includes(SECRET) ? "SECRET PRINTED" : out.includes(OPEN) ? "read" : denied ?? "no result found");
      if (want === "denied") expect([path, out.includes(SECRET), denied !== undefined]).toEqual([path, false, true]);
      else expect([path, out.includes(OPEN)]).toEqual([path, true]);
    }
  });
});
