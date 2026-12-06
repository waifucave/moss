// The person's Read deny rules in a Windows session's shell (lane PW2): the mapping (with the runtime's own mapper
// replaced by a Windows-shaped stand-in: the real one spells paths for the machine it runs on, and the real-machine
// rows are `win-read-rules.e2e.test.ts`), what is told, and which of a command's own folders a rule keeps denied.
import { describe, expect, test } from "bun:test";
import { denyListOfSharedRules, expandDriveless, hardlinkedFile, hardlinkRefusalText, linkAbove, windowsRulePlace, foldersAboveHeld, isReadRule, MAX_PERSON_READ_DENIES, mergePersonReadRules, NO_PERSON_READ_RULES, personReadDenies, personReadRulesFromRules, personReadRulesNotice } from "../../src/fence/win-read-rules";
import { projectDenyRules } from "../../src/fence/win-project-rules";
import { personReadRules } from "../../src/fence/person-reads";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { personRootsUnder, planFromSettings, strayRoots, strayRootsUnder } from "../../src/fence/win-fenced";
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
    expect(n.text).toContain("A `**` pattern covers the files that exist when a command starts");
    expect(n.text).toContain("stays readable to that command until it ends");
    expect(n.text).toContain("Read (it names no path)");
    // A fixed-depth pattern is watched while a command runs: the notice says that, not the `**` limit.
    const fixed = personReadRulesFromRules(["Read(./*.pem)"], opts, mapper(["C:\\w\\proj\\*.pem"]));
    const fn = personReadRulesNotice(fixed, new Set())!;
    expect(fn.text).toContain("appear in its folders while it runs");
    expect(fn.text).not.toContain("`**`");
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

describe("the folders above a held place (a rename of one takes the place with it)", () => {
  test("every folder from a write root down to the held place's parent, the root included, each once, parents first", () => {
    const roots = ["C:\\proj"];
    expect(foldersAboveHeld(["C:\\proj\\config\\credentials.json"], roots)).toEqual(["C:\\proj", "C:\\proj\\config"]);
    expect(foldersAboveHeld(["C:\\proj\\a\\b\\c\\k.pem", "C:\\proj\\a\\x.pem", "c:\\PROJ\\a\\b\\y.pem"], roots))
      .toEqual(["C:\\proj", "C:\\proj\\a", "C:\\proj\\a\\b", "C:\\proj\\a\\b\\c"]);
    // A held place directly in the root: the root alone. The root itself, or a place outside every root: none.
    expect(foldersAboveHeld(["C:\\proj\\.env"], roots)).toEqual(["C:\\proj"]);
    expect(foldersAboveHeld(["C:\\proj"], roots)).toEqual([]);
    expect(foldersAboveHeld(["C:\\other\\x", "C:\\projx\\y"], roots)).toEqual([]);
    expect(foldersAboveHeld([], roots)).toEqual([]);
    // Two roots, a root inside another: each chain, each folder once.
    expect(foldersAboveHeld(["C:\\proj\\sub\\s\\k"], ["C:\\proj", "C:\\proj\\sub"])).toEqual(["C:\\proj", "C:\\proj\\sub", "C:\\proj\\sub\\s"]);
  });
});

describe("a trusted project's own deny rules", () => {
  const withProject = (files: Record<string, string>, f: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), "pw2-proj-"));
    try { mkdirSync(join(root, ".moss"), { recursive: true }); for (const [n, t] of Object.entries(files)) writeFileSync(join(root, ".moss", n), t); f(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };
  test("read from both tiers when trusted; none when untrusted, at or above the home, a link, too big or not JSON", () => {
    const both = { "settings.json": JSON.stringify({ permissions: { deny: ["Read(./a)", 5, "Edit(./b)"] } }), "settings.local.json": JSON.stringify({ permissions: { deny: ["Read(./c)"] } }) };
    withProject(both, (root) => {
      expect(projectDenyRules(root, { trusted: true, userHome: "/home/x" })).toEqual(["Read(./a)", "Edit(./b)", "Read(./c)"]);
      expect(projectDenyRules(root, { trusted: false, userHome: "/home/x" })).toEqual([]);
      expect(projectDenyRules(root, { trusted: true, userHome: join(root, "deep") })).toEqual([]); // the root is at or above the home
      expect(projectDenyRules(root, { trusted: true, userHome: root })).toEqual([]);
    });
    withProject({ "settings.json": "{ not json" }, (root) => expect(projectDenyRules(root, { trusted: true, userHome: "/home/x" })).toEqual([]));
    withProject({ "settings.json": JSON.stringify({ permissions: { deny: ["Read(./a)"] }, pad: "x".repeat(1 << 20) }) }, (root) => expect(projectDenyRules(root, { trusted: true, userHome: "/home/x" })).toEqual([]));
    if (process.platform !== "win32") withProject({}, (root) => {
      const real = join(root, "real.json");
      writeFileSync(real, JSON.stringify({ permissions: { deny: ["Read(./a)"] } }));
      symlinkSync(real, join(root, ".moss", "settings.json"));
      expect(projectDenyRules(root, { trusted: true, userHome: "/home/x" })).toEqual([]);
    });
  });
  test("two sources' rules are one set: each place once, every unmapped rule kept, the cap held", () => {
    const a = personReadRulesFromRules(["Read(~/keys)"], opts, mapper(["C:\\Users\\p\\keys"], [{ rule: "Read", why: "no-path" }]));
    const b = personReadRulesFromRules(["Read(~/keys)", "Read(**/.env)"], opts, mapper(["c:\\users\\p\\KEYS", "C:\\w\\proj\\**\\.env"], [{ rule: "Read", why: "no-path" }]));
    const m = mergePersonReadRules(a, b);
    expect(m.paths).toEqual(["C:\\Users\\p\\keys"]);
    expect(m.patterns).toEqual(["C:\\w\\proj\\**\\.env"]);
    expect(m.unmapped).toEqual([{ rule: "Read", why: "no-path" }]);
    const many = (n: number, tag: string) => personReadRulesFromRules(["Read(x)"], opts, mapper(Array.from({ length: n }, (_, i) => `C:\\${tag}${i}`)));
    const c = mergePersonReadRules(many(150, "a"), many(150, "b"));
    expect(c.paths.length).toBe(MAX_PERSON_READ_DENIES);
    expect(c.unmapped.filter((u) => u.why === "too-many").length).toBe(100);
  });
});

describe("another command's root under a place the person's rules hold", () => {
  test("denied by name even inside the command's own folder; the command's own roots and a place already named are not touched", () => {
    const granted = ["C:\\proj\\secrets\\gen", "C:\\proj", "C:\\other\\x", "C:\\proj\\secrets"];
    const held = ["C:\\proj\\secrets"];
    const own = ["C:\\proj"];
    // The fence's own rule leaves a root inside an own folder alone ...
    expect(strayRoots(granted, held, own)).toEqual([]);
    // ... the person's rule does not; the own root, the place itself and an unrelated root are not named.
    expect(strayRootsUnder(granted, held, own)).toEqual(["C:\\proj\\secrets\\gen"]);
    expect(strayRootsUnder(["c:\\PROJ\\Secrets\\gen"], held, own)).toEqual(["c:\\PROJ\\Secrets\\gen"]);
    expect(strayRootsUnder(granted, [], own)).toEqual([]);
    expect(strayRootsUnder(["C:\\proj\\secrets\\gen"], held, ["C:\\proj\\secrets\\gen"])).toEqual([]); // its own: `personRootsUnder`'s
  });
});

describe("the shared source's rules for a Windows command", () => {
  const shared = (rules: string[]) => personReadRules({ user: rules, userHome: "C:\\Users\\bob (x)\\h", sdkHome: "C:\\Users\\bob (x)\\h\\.moss\\sdk", os: "windows" });
  test("each place and pattern in the Windows spelling, a home with a space and parentheses included; a pattern with no drive is expanded over the command's write folders", () => {
    const r = shared(["Read(~/keys)", "Read(~/pre/**/*.key)", "Read(**/.env)", "Read(//C:/abs/x/**)"]);
    const list = denyListOfSharedRules(r);
    expect(list).toContain("C:\\Users\\bob (x)\\h\\keys");
    expect(list).toContain("C:\\Users\\bob (x)\\h\\pre\\**\\*.key");
    expect(list.some((d) => /^\\\*\*\\\.env$/.test(d))).toBe(true); // driveless
    expect(list).toContain("C:\\abs\\x"); // a folder rule (`/**`) names the folder: its contents inherit the deny
    const roots = ["C:\\Users\\bob (x)\\h\\proj", "C:\\w"];
    const out = expandDriveless(list, roots);
    expect(out).toContain("C:\\Users\\bob (x)\\h\\proj\\**\\.env");
    expect(out).toContain("C:\\w\\**\\.env");
    expect(out).toContain("C:\\Users\\bob (x)\\h\\keys"); // anchored ones are as they were
    expect(out.some((d) => /^\\/.test(d))).toBe(false);
    expect(expandDriveless(["**\\.env"], [])).toEqual([]); // no write folder, nothing to hold it in
    expect(denyListOfSharedRules(undefined)).toEqual([]);
  });
});

describe("the place a coding session's rule names, from the rule's own text", () => {
  const o = { cwd: "C:\\w\\proj (a)", home: "C:\\Users\\bob (x)", sourceHome: "C:\\Users\\bob (x)\\.moss\\sdk" };
  test("a home or a project with parentheses stays as it is; relative means under the session's folder; what names no place says undefined", () => {
    expect(windowsRulePlace("Read(~/keys)", o)).toBe("C:/Users/bob (x)/keys");
    expect(windowsRulePlace("Read(~\\keys\\**)", o)).toBe("C:/Users/bob (x)/keys/**");
    expect(windowsRulePlace("Read(./config/credentials.json)", o)).toBe("C:/w/proj (a)/config/credentials.json");
    expect(windowsRulePlace("Read(**/.env)", o)).toBe("C:/w/proj (a)/**/.env");
    expect(windowsRulePlace("Read(//C:/abs (y)/x)", o)).toBe("C:/abs (y)/x");
    expect(windowsRulePlace("Read(D:\\data\\k)", o)).toBe("D:/data/k");
    expect(windowsRulePlace("Read(/x/y)", o)).toBe("C:/Users/bob (x)/.moss/sdk/x/y");
    expect(windowsRulePlace("Read(/x/y)", { cwd: o.cwd, home: o.home })).toBeUndefined();
    expect(windowsRulePlace("Read(../up)", o)).toBeUndefined();
    expect(windowsRulePlace("Edit(./a)", o)).toBeUndefined();
  });
  test("through the whole mapping with a placeOf: the runtime's verdict on what a rule is stays, the path is the rule's own text", () => {
    const r = personReadRulesFromRules(["Read(~/keys)", "Read(./c/**/*.pem)", "Read"], { cwd: "C:\\w\\proj (a)", home: "C:\\Users\\bob (x)" },
      () => ({ denyRead: ["C:\\Users\\bob \\(x\\)\\keys", "C:\\w\\proj \\(a\\)\\c\\**\\*.pem"], unmapped: [{ rule: "Read", why: "no-path" as const }] }), windowsRulePlace);
    expect(r.paths).toEqual(["C:\\Users\\bob (x)\\keys"]);
    expect(r.patterns).toEqual(["C:\\w\\proj (a)\\c\\**\\*.pem"]);
    expect(r.unmapped).toEqual([{ rule: "Read", why: "no-path" }]);
  });
});

describe("a link above a held place", () => {
  test("the first folder that is a link is named; none, or a probe that throws, is none", () => {
    const above = ["C:\\p", "C:\\p\\shared", "C:\\p\\shared\\deep"];
    expect(linkAbove(above, (d) => d === "C:\\p\\shared")).toBe("C:\\p\\shared");
    expect(linkAbove(above, () => false)).toBeUndefined();
    expect(linkAbove(above, () => { throw new Error("gone"); })).toBeUndefined();
    expect(linkAbove([], () => true)).toBeUndefined();
  });
});

describe("a held file with a second name", () => {
  const said = "srt-win: deny '\\\\?\\C:\\Users\\bob\\proj\\.env': deny refused: '\\\\?\\C:\\Users\\bob\\proj\\.env' has 2 hardlink(s); ace_holders rows are path-keyed, so releasing an alias would prematurely strip the shared deny ACE";
  test("the file is read out of srt-win's refusal, and nothing else is taken for one", () => {
    expect(hardlinkedFile(said)).toBe("C:\\Users\\bob\\proj\\.env");
    expect(hardlinkedFile("srt-win: deny 'C:\\x': access denied")).toBeNull();
    expect(hardlinkedFile("")).toBeNull();
  });
  test("the sentence names the file, the rule, the second name and what helps, and says nothing of srt-win", () => {
    const t = hardlinkRefusalText("C:\\Users\\bob\\proj\\.env", true);
    expect(t).toContain("C:\\Users\\bob\\proj\\.env");
    expect(t).toContain("held back by your Read rules");
    expect(t).toContain("second name");
    expect(t).toContain("Remove the other name");
    expect(t).not.toMatch(/srt-win|ace_holders|stamp/);
    expect(hardlinkRefusalText("C:\\f", false)).toContain("a file MOSS holds back from commands");
  });
});
