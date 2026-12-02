// The person's read rules as a bot meets them (fence/person-reads.ts): each rule spelled absolute for the runtime, the
// path the shell's sandbox denies, and what can't be held said in a sentence. The mapping is the runtime's own
// (`ruleSandboxPathsFor`): a row compares with it, so the two can't drift.
import { describe, expect, test } from "bun:test";
import { ruleSandboxPathsFor } from "@waifucave/clover-agent-runtime/sandbox";
import { PERSON_READ_RULES_MAX, personReadRefusal, personReadRules } from "../../src/fence/person-reads";

const HOME = "/Users/pat";
const SDK = "/Users/pat/.moss/sdk";
const rules = (user: string[], over: { managed?: string[]; os?: "linux" | "macos" } = {}) => personReadRules({ user, userHome: HOME, sdkHome: SDK, ...over });

describe("which rules count", () => {
  test("only Read deny entries of the list: Skill, Bash, Edit and WebFetch toggles are none of its business and never said as unheld", () => {
    const r = rules(["Skill(commit)", "Bash(rm -rf:*)", "Edit(~/x)", "WebFetch(domain:evil.test)", "Read(~/.ssh/**)", 7 as never]);
    expect(r.held.map((h) => h.rule)).toEqual(["Read(~/.ssh/**)"]);
    expect(r.unmapped).toEqual([]);
  });

  test("no rules: nothing to hand the runtime", () => {
    const r = rules([]);
    expect(r.managedSettings).toBeUndefined();
    expect(r.denyRead).toEqual([]);
  });

  test("the managed policy's rules join the person's, once each", () => {
    const r = rules(["Read(~/a/**)"], { managed: ["Read(~/a/**)", "Read(~/b/**)"] });
    expect(r.held.map((h) => h.rule)).toEqual(["Read(~/a/**)", "Read(~/b/**)"]);
  });
});

describe("spelled absolute, never against the bot's scratch folder", () => {
  test("`~/x` is the user's home; `//x` as written; `/x` is the settings source's own root", () => {
    const r = rules(["Read(~/.ssh/**)", "Read(//etc/secret/**)", "Read(/private/**)"]);
    expect(r.held.map((h) => h.held)).toEqual(["Read(//Users/pat/.ssh/**)", "Read(//etc/secret/**)", "Read(//Users/pat/.moss/sdk/private/**)"]);
    expect(r.denyRead).toEqual(["/Users/pat/.ssh", "/etc/secret", "/Users/pat/.moss/sdk/private"]);
  });

  test("a relative pattern is read as 'in any folder': `**/.env`, `.env`, `./.env`, `*.pem`, `secrets/**`", () => {
    const r = rules(["Read(**/.env)", "Read(.env)", "Read(./.env)", "Read(*.pem)", "Read(secrets/**)"]);
    // The first three are one rule once spelled: held once.
    expect(r.held.map((h) => h.held)).toEqual(["Read(//**/.env)", "Read(//**/*.pem)", "Read(//**/secrets/**)"]);
    expect(r.patterns).toContain("/**/.env");
    expect(r.patterns).toContain("/**/*.pem");
  });

  test("a user's home with a bracket or a space is escaped in the rule, and said as not held for commands", () => {
    const r = personReadRules({ user: ["Read(~/.ssh/**)"], userHome: "/Users/pat [work]", sdkHome: "/Users/pat [work]/.moss/sdk" });
    expect(r.held[0]!.held).toBe("Read(//Users/pat \\\\[work\\\\]/.ssh/**)");
    // The runtime's mapping keeps the escape, which the shell's sandbox reads as a letter: said as held in part.
    expect(r.held[0]!.path).toContain("\\");
    expect(r.partial.map((p) => p.why)).toEqual(["odd-name"]);
  });

  test("a relative pattern that climbs names no place: said, not held", () => {
    const r = rules(["Read(../outside/**)", "Read(a/../../b)"]);
    expect(r.held).toEqual([]);
    expect(r.unmapped.map((u) => u.why)).toEqual(["up", "up"]);
    expect(r.unmapped[0]!.say).toContain("Read(../outside/**)");
  });

  test("the path for the shell's sandbox is the runtime's own mapping of the spelled rule", () => {
    for (const rule of ["Read(~/.aws/**)", "Read(//var/db/**)", "Read(**/.env)", "Read(~/Documents/notes.md)"]) {
      const mine = rules([rule]).held[0]!;
      const theirs = ruleSandboxPathsFor([{ rule: mine.held, behavior: "deny" }], { cwd: "/somewhere/else", home: HOME, sourceHome: SDK });
      expect(theirs.denyRead).toEqual([mine.path]);
      expect(theirs.unmapped).toEqual([]);
    }
  });
});

describe("what can't be held is said", () => {
  test("`Read` with no path turns the file tool off, and says commands still read", () => {
    const r = rules(["Read"]);
    expect(r.managedSettings).toEqual({ permissions: { deny: ["Read"] } });
    expect(r.unmapped).toHaveLength(1);
    expect(r.unmapped[0]!.why).toBe("no-path");
    expect(r.denyRead).toEqual([]);
  });

  test("on Linux a pattern is held in part, said once; a plain path is not", () => {
    const linux = rules(["Read(**/.env)", "Read(~/.ssh/**)"], { os: "linux" });
    expect(linux.partial.map((p) => p.rule)).toEqual(["Read(**/.env)"]);
    expect(linux.partial[0]!.say).toContain("only inside the folders they can write");
    expect(rules(["Read(**/.env)"], { os: "macos" }).partial).toEqual([]);
  });

  test("a rule past the cap, or too long, is said, never silently dropped", () => {
    const many = Array.from({ length: PERSON_READ_RULES_MAX + 2 }, (_, i) => `Read(~/f${i}/**)`);
    const r = rules(many);
    expect(r.held).toHaveLength(PERSON_READ_RULES_MAX);
    expect(r.unmapped.map((u) => u.why)).toEqual(["too-many", "too-many"]);
    expect(rules([`Read(~/${"a".repeat(3_000)})`]).unmapped[0]!.why).toBe("too-long");
  });

  test("the signature changes with the rules and not with their order", () => {
    expect(rules(["Read(~/a/**)", "Read(~/b/**)"]).signature).toBe(rules(["Read(~/b/**)", "Read(~/a/**)"]).signature);
    expect(rules(["Read(~/a/**)"]).signature).not.toBe(rules(["Read(~/a/**)", "Read(~/b/**)"]).signature);
  });
});

test("a refusal is plain words naming the person's rule, never JSON", () => {
  const said = personReadRefusal("Read", "~/.ssh/id_ed25519", "Read(~/.ssh/**)");
  expect(said).toBe("Read was not run: ~/.ssh/id_ed25519 is ruled out by a read rule the person set (Read(~/.ssh/**)), which bots follow too. Don't look for another way to it: if it matters, tell them it was refused by their rule.");
  expect(said.startsWith("{")).toBe(false);
});
