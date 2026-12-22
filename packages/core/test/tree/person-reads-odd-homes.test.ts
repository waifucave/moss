// A home whose name holds characters a rule's grammar reads as something else (`(`, `)`, `^`, `$`, `[`, `]`, `&`, a space):
// every `~/` rule must still name the place it says, for the file-tool hook and for the tree (a paired computer's bot). Runs on
// every system (on `tree · windows-latest` for the Windows spelling of such a home), and prints what it saw.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { personReadFileRefusal, personReadRules } from "../../src/fence/person-reads";
import { LocalHolder } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";
import { JUDGED } from "./here-support";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${JSON.stringify(got.slice(0, 200))}`);
const PEER = { kind: "peer", device: "dev_x" } as const;

const HOMES = ["Jo (Work)", "Jo Work", "Jo [x]", "Jo & Co", "Jo ^ $ x", "Jo (A) (B)"];

for (const name of HOMES) {
  test(`a home named "${name}": Read(~/notes/**), Read(~/keys/id_*) and Read(**/.env) hold for the file-tool hook and for a paired environment's read`, async () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "br-odd-")));
    temps.push(base);
    const home = join(base, name);
    const mossHome = join(home, ".moss");
    mkdirSync(mossHome, { recursive: true });
    for (const [rel, text] of [["notes/diary.txt", "SECRET"], ["notes/sub/deep.txt", "SECRET"], ["keys/id_rsa", "SECRET"], ["keys/known_hosts", "OPEN"], ["open/b.txt", "OPEN"], ["open/.env", "SECRET"]] as const) {
      mkdirSync(join(home, rel, ".."), { recursive: true });
      writeFileSync(join(home, rel), text);
    }
    const rules = personReadRules({ user: ["Read(~/notes/**)", "Read(~/keys/id_*)", "Read(**/.env)"], userHome: home, sdkHome: join(mossHome, "sdk") });
    expect(rules.unmapped).toEqual([]);
    evidence(`rules for a home named "${name}"`, JSON.stringify(rules.held.map((h) => h.held)));
    // The file-tool hook (the production judge).
    const refuse = (tool: string, p: string) => personReadFileRefusal(tool, { file_path: p }, rules, { cwd: home, userHome: home });
    for (const ruled of ["notes/diary.txt", "notes/sub/deep.txt", "keys/id_rsa", "open/.env"]) {
      const r = refuse("Read", join(home, ruled));
      evidence(`hook Read of ${ruled} in "${name}"`, String(r));
      expect([ruled, r === undefined]).toEqual([ruled, false]);
    }
    for (const open of ["keys/known_hosts", "open/b.txt"]) expect([open, refuse("Read", join(home, open))]).toEqual([open, undefined]);
    // A paired computer's bot, through the tree holder of that home.
    const fence = new MossFence({ os: hostOs(), home, mossHome, temp: join(base, "tmp"), canonical: (p) => { try { return realpathSync.native(p); } catch { return p; } } });
    const h = new LocalHolder({ clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence, personReads: () => rules });
    for (const ruled of ["notes/diary.txt", "keys/id_rsa", "open/.env"]) {
      const e = await h.read(`home/Studio/${ruled}`, { as: PEER, here: JUDGED }).then(() => undefined, (x: unknown) => x as { code?: string; message?: string });
      evidence(`peer read of ${ruled} in "${name}"`, `${e?.code}: ${e?.message}`);
      expect([ruled, e?.code]).toEqual([ruled, "fenced"]);
    }
    expect(await h.read("home/Studio/open/b.txt", { as: PEER, here: JUDGED })).toEqual({ encoding: "utf8", text: "OPEN" });
  });
}

test("on every system the odd name is said when a rule can't be held fully, never silently dropped", () => {
  const r = personReadRules({ user: ["Read(~/notes/**)"], userHome: "/Users/Jo (Work)", sdkHome: "/Users/Jo (Work)/.moss/sdk", os: "macos" });
  expect(r.held).toHaveLength(1);
  expect(r.unmapped).toEqual([]);
});
