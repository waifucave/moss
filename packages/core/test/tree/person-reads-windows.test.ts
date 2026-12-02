// What only a Windows disk does to a name, through the one judge (`fence/person-reads.ts`): a stream suffix names its file,
// trailing dots and spaces fall away, letters fold, and the rule's fixed prefix is the folder as `realpath` spells it. Runs
// on every system, and on `tree · windows-latest` for real (rows that need Windows skip elsewhere).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { personReadDenied, personReadRules } from "../../src/fence/person-reads";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const win = process.platform === "win32";
const onlyWindows = win ? test : test.skip;
const evidence = (what: string, got: string) => console.log(`evidence: ${what} -> ${JSON.stringify(got)}`);

function home() {
  const h = realpathSync.native(mkdtempSync(join(tmpdir(), "br-win-")));
  temps.push(h);
  mkdirSync(join(h, "open"), { recursive: true });
  mkdirSync(join(h, "notes"), { recursive: true });
  mkdirSync(join(h, "proj", "deep"), { recursive: true });
  writeFileSync(join(h, "open", ".env"), "S");
  writeFileSync(join(h, "notes", "diary.txt"), "S");
  writeFileSync(join(h, "proj", "deep", ".env"), "S");
  return h;
}
const judge = (h: string, rule: string, path: string) =>
  personReadDenied(path, personReadRules({ user: [rule], userHome: h, sdkHome: join(h, ".moss", "sdk") }), { userHome: h });

onlyWindows("a stream suffix, a trailing dot or space and another letter case name the same file under a pattern rule (**/.env)", () => {
  const h = home();
  for (const name of [".env", ".ENV", ".env::$DATA", ".env:stream", ".env.", ".env "]) {
    const r = judge(h, "Read(**/.env)", join(h, "open", name));
    evidence(`**/.env against ${name}`, String(r));
    expect([name, r]).toEqual([name, "Read(**/.env)"]);
  }
  expect(judge(h, "Read(**/.env)", join(h, "open", ".env.example"))).toBeUndefined();
});

onlyWindows("a fixed-prefix pattern (a folder before the wildcard) holds on a real Windows path, in any case, by stream and with `..`", () => {
  const h = home();
  const cases: [string, string, string[]][] = [
    ["Read(~/notes/*.txt)", join(h, "notes", "diary.txt"), [join(h, "notes", "diary.txt"), join(h, "NOTES", "DIARY.TXT"), join(h, "notes", "diary.txt::$DATA"), join(h, "open", "..", "notes", "diary.txt")]],
    ["Read(~/proj/**/.env)", join(h, "proj", "deep", ".env"), [join(h, "proj", "deep", ".env"), join(h, "PROJ", "deep", ".ENV"), join(h, "proj", "deep", ".env::$DATA")]],
    ["Read(~\\notes\\*.txt)", join(h, "notes", "diary.txt"), [join(h, "notes", "diary.txt")]],
  ];
  for (const [rule, , asks] of cases) for (const a of asks) {
    const r = judge(h, rule, a);
    evidence(`${rule} against ${a.slice(h.length)}`, String(r));
    expect([rule, a, r]).toEqual([rule, a, rule]);
  }
  expect(judge(h, "Read(~/notes/*.txt)", join(h, "notes", "diary.md"))).toBeUndefined();
  expect(judge(h, "Read(~/notes/*.txt)", join(h, "open", "diary.txt"))).toBeUndefined();
});

test("on every system a fixed-prefix pattern holds at the path as the disk spells it", () => {
  const h = home();
  expect(judge(h, "Read(~/notes/*.txt)", join(h, "notes", "diary.txt"))).toBe("Read(~/notes/*.txt)");
  expect(judge(h, "Read(~/proj/**/.env)", join(h, "proj", "deep", ".env"))).toBe("Read(~/proj/**/.env)");
  expect(judge(h, "Read(~/notes/*.txt)", join(h, "notes", "diary.md"))).toBeUndefined();
});
