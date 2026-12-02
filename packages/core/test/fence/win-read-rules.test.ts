// The person's Read deny rules in a Windows session's shell (lane PW2): the mapping (with the runtime's own mapper
// replaced by a Windows-shaped stand-in: the real one spells paths for the machine it runs on, and the real-machine
// rows are `win-read-rules.e2e.test.ts`), what is told, and which of a command's own folders a rule keeps denied.
import { describe, expect, test } from "bun:test";
import { isReadRule, MAX_PERSON_READ_DENIES, NO_PERSON_READ_RULES, personReadDenies, personReadRulesFromRules, personReadRulesNotice } from "../../src/fence/win-read-rules";
import { personRootsUnder, planFromSettings } from "../../src/fence/win-fenced";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { FencedRun, FencedSpawner } from "../../src/fence/spawn";

const opts = { cwd: "C:\\w\\proj", home: "C:\\Users\\p", sourceHome: "C:\\Users\\p\\.moss\\sdk" };
const mapper = (denyRead: string[], unmapped: { rule: string; why: "no-path" | "unresolvable-anchor" | "tool-not-mapped" | "ask" }[] = []) =>
  () => ({ denyRead, unmapped });

describe("the person's Read deny rules in the Windows shell: the mapping", () => {
  test("only Read rules are taken, each once; paths and patterns are told apart; the runtime's unmapped rules are kept", () => {
    expect(isReadRule("Read(~/keys)")).toBe(true);
    expect(isReadRule("Read")).toBe(true);
    expect(isReadRule("ReadMcpResourceTool(x)")).toBe(false);
    expect(isReadRule("Edit(./dist)")).toBe(false);
    expect(isReadRule("Bash(rm *)")).toBe(false);
    let seen: readonly { rule: string; behavior: string }[] = [];
    const r = personReadRulesFromRules(["Read(~/keys)", "Read(~/keys)", "Edit(./dist)", "Bash(rm *)", "Read(**/.env)", "Read"], opts, (rules) => {
      seen = rules;
      return { denyRead: ["C:\\Users\\p\\keys", "C:\\w\\proj\\**\\.env", "c:\\users\\p\\KEYS"], unmapped: [{ rule: "Read", why: "no-path" }] };
    });
    expect(seen).toEqual([{ rule: "Read(~/keys)", behavior: "deny" }, { rule: "Read(**/.env)", behavior: "deny" }, { rule: "Read", behavior: "deny" }]);
    expect(r.paths).toEqual(["C:\\Users\\p\\keys"]);
    expect(r.patterns).toEqual(["C:\\w\\proj\\**\\.env"]);
    expect(r.unmapped).toEqual([{ rule: "Read", why: "no-path" }]);
    expect(personReadDenies(r)).toEqual(["C:\\Users\\p\\keys", "C:\\w\\proj\\**\\.env"]);
  });

  test("no Read rule: nothing is asked of the runtime and nothing is said", () => {
    const r = personReadRulesFromRules(["Edit(./dist)", "Skill(x)"], opts, () => { throw new Error("must not be called"); });
    expect(r).toBe(NO_PERSON_READ_RULES);
    expect(personReadRulesNotice(r, new Set())).toBeNull();
  });

  test("a deny that is not a Windows path is unmapped, never taken as a path; past the cap the rest are unmapped", () => {
    const r = personReadRulesFromRules(["Read(//opt/x)"], opts, mapper(["/opt/x", "C:\\ok"]));
    expect(r.paths).toEqual(["C:\\ok"]);
    expect(r.unmapped).toEqual([{ rule: "/opt/x", why: "not-a-windows-path" }]);
    const many = Array.from({ length: MAX_PERSON_READ_DENIES + 5 }, (_, i) => `C:\\d\\${i}`);
    const capped = personReadRulesFromRules(["Read(x)"], opts, mapper(many));
    expect(capped.paths.length).toBe(MAX_PERSON_READ_DENIES);
    expect(capped.unmapped.length).toBe(5);
    expect(capped.unmapped.every((u) => u.why === "too-many")).toBe(true);
    expect(personReadRulesNotice(capped, new Set())!.text).toContain("only the first 200 denies are held");
  });

  test("the notice says what is held and what is not, once for one set of rules", () => {
    const told = new Set<string>();
    const r = personReadRulesFromRules(["Read(~/keys)", "Read(**/.env)", "Read"], opts, mapper(["C:\\Users\\p\\keys", "C:\\w\\proj\\**\\.env"], [{ rule: "Read", why: "no-path" }]));
    const n = personReadRulesNotice(r, told)!;
    expect(n.kind).toBe("read-rules-shell");
    expect(n.text).toContain("1 place(s) and 1 pattern(s)");
    expect(n.text).toContain("A pattern covers the files that exist when a command starts");
    expect(n.text).toContain("Read (it names no path)");
    expect(personReadRulesNotice(r, told)).toBeNull();
    const more = personReadRulesFromRules(["Read(~/keys)"], opts, mapper(["C:\\Users\\p\\keys"]));
    expect(personReadRulesNotice(more, told)).not.toBeNull();
  });
});

describe("a rule is never re-opened by what MOSS grants the command", () => {
  test("a root or read grant at or under a held deny is named; one above it, beside it or unrelated is not", () => {
    const held = ["C:\\Users\\p\\private", "C:\\Users\\p\\proj\\secrets"];
    expect(personRootsUnder(held, ["C:\\Users\\p\\private\\work", "C:\\Users\\p\\proj", "C:\\Users\\p", "C:\\Users\\p\\proj\\secrets"]))
      .toEqual(["C:\\Users\\p\\private\\work", "C:\\Users\\p\\proj\\secrets"]);
    expect(personRootsUnder(held, ["c:\\users\\P\\PRIVATE\\Work", "C:\\Users\\p\\privateer"])).toEqual(["c:\\users\\P\\PRIVATE\\Work"]);
    expect(personRootsUnder([], ["C:\\Users\\p\\private"])).toEqual([]);
  });

  test("the fence's own plan leaves a command's roots out of its denies' reach (the exception the person's rules do not use)", () => {
    // A bot's scratch lies under the MOSS home it may not read: the plan excepts its roots. The person's rules are not in the plan's
    // own settings, so that exception is made only for what the fence itself denies; a root under a person's deny is taken out of it.
    const plan = planFromSettings({ filesystem: { allowWrite: ["C:\\m\\scratch", "C:\\Users\\p\\private\\work"], denyRead: ["C:\\m"] } } as never);
    expect(plan.denyReadExcept).toEqual(["C:\\m\\scratch", "C:\\Users\\p\\private\\work"]);
    const stray = personRootsUnder(["C:\\Users\\p\\private"], plan.writeRoots);
    expect(stray).toEqual(["C:\\Users\\p\\private\\work"]);
    expect(plan.denyReadExcept.filter((e) => !stray.includes(e))).toEqual(["C:\\m\\scratch"]);
  });
});

describe("the shell tool hands the rules to the run", () => {
  const caller = { kind: "session", sessionId: "s1", sessionKind: "coding" } as never;
  const run = async (o: { rules?: ReturnType<typeof personReadRulesFromRules> }) => {
    const seen: FencedRun[] = [];
    const told: { kind: string; text: string }[] = [];
    const spawner = { available: true, run: async (r: FencedRun) => { seen.push(r); return { kind: "done", stdout: "ok", stderr: "", code: 0 }; } } as unknown as FencedSpawner;
    const bash = windowsShellTools({
      spawner, caller, kind: "side-thread", cwd: () => "C:\\w\\proj", sandbox: () => ({ filesystem: { allowWrite: ["C:\\w\\proj"], denyRead: ["C:\\m"] } }) as never,
      userHome: "C:\\Users\\p", temp: "C:\\t", mossHome: "C:\\m",
      ...(o.rules === undefined ? {} : { personReadRules: () => o.rules!, onPersonReadRules: (n: { kind: string; text: string }) => told.push(n) }),
    }).find((t) => t.name === "Bash")!;
    await bash.run({ command: "echo a" });
    await bash.run({ command: "echo b" });
    return { seen, told };
  };
  test("each command carries the rules; the sandbox settings are untouched; the person is told once", async () => {
    const rules = personReadRulesFromRules(["Read(~/keys)"], opts, mapper(["C:\\Users\\p\\keys"]));
    const { seen, told } = await run({ rules });
    expect(seen.length).toBe(2);
    for (const r of seen) {
      expect(r.personReadDenies).toEqual(["C:\\Users\\p\\keys"]);
      expect(r.sandbox?.filesystem?.denyRead).toEqual(["C:\\m"]);
    }
    expect(told.length).toBe(1);
  });
  test("a session with no rules source runs exactly as before", async () => {
    const { seen, told } = await run({});
    expect(seen.every((r) => r.personReadDenies === undefined)).toBe(true);
    expect(told).toEqual([]);
  });
});
