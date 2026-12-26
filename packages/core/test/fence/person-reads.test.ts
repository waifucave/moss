// The person's read rules as a bot meets them (fence/person-reads.ts): each rule spelled absolute for the runtime, the
// path the shell's sandbox denies, and what can't be held said in a sentence. The mapping is the runtime's own
// (`ruleSandboxPathsFor`): a row compares with it, so the two can't drift.
import { describe, expect, test } from "bun:test";
import { ruleSandboxPathsFor } from "@waifucave/clover-agent-runtime/sandbox";
import { mkdirSync, mkdtempSync, linkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identOf, patternForms, windowsRegexSource, PERSON_READ_RULES_MAX, personReadDenied, personReadRefusal, personReadRules } from "../../src/fence/person-reads";

const HOME = "/Users/pat";
const SDK = "/Users/pat/.moss/sdk";
const rules = (user: string[], over: { managed?: string[]; os?: "linux" | "macos" | "windows" } = {}) => personReadRules({ user, userHome: HOME, sdkHome: SDK, ...over });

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
  test("a Windows share is the same rule by its network path and the SDK's share anchor", () => {
    const r = personReadRules({
      user: ["Read(\\\\storage\\team\\private\\**)", "Read(//UNC/storage/team/private/**)", "Read(//UNC/storage/team/notes/*.txt)"],
      userHome: "C:\\Users\\pat", sdkHome: "C:\\Users\\pat\\.moss\\sdk", os: "windows",
    });
    expect(r.managedSettings?.permissions.deny).toEqual(["Read(//UNC/storage/team/private/**)", "Read(//UNC/storage/team/notes/*.txt)"]);
    expect(r.literal).toEqual(["//storage/team/private"]);
    expect(r.patterns).toEqual(["//storage/team/notes/*.txt"]);
    expect(r.unmapped).toEqual([]);
  });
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

  test("a user's home with a bracket, a space, a paren, ^ or $: the rule handed to the runtime is escaped, and the place held is the home as it is (no odd-name notice: it is held)", () => {
    const r = personReadRules({ user: ["Read(~/.ssh/**)", "Read(~/keys/id_*)"], userHome: "/Users/pat [work] (x)", sdkHome: "/Users/pat [work] (x)/.moss/sdk", os: "macos" });
    expect(r.held[0]!.held).toContain("\\");
    // The literal place is the plain path; a pattern's prefix is in the sandbox's own glob dialect.
    expect(r.held[0]!.path).toBe("/Users/pat [work] (x)/.ssh");
    expect(r.held[1]!.path).toBe("/Users/pat [[]work] (x)/keys/id_*");
    expect(r.partial.map((p) => p.why)).toEqual([]);
    expect(r.unmapped).toEqual([]);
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
    // The pattern, and the one sentence that plugins' processes are not fenced off macOS.
    expect(linux.partial.map((p) => p.why)).toEqual(["linux-pattern", "plugins-unfenced"]);
    expect(linux.partial[0]!.rule).toBe("Read(**/.env)");
    expect(linux.partial[0]!.say).toContain("only inside the folders they can write");
    expect(linux.partial[0]!.say).toContain("another of your environments");
    expect(linux.partial[1]!.say).toContain("plugins start");
    expect(rules(["Read(**/.env)"], { os: "macos" }).partial).toEqual([]);
  });

  test("a rule past the cap, or too long, is said, never silently dropped", () => {
    const many = Array.from({ length: PERSON_READ_RULES_MAX + 2 }, (_, i) => `Read(~/f${i}/**)`);
    const r = rules(many);
    expect(r.held).toHaveLength(PERSON_READ_RULES_MAX);
    expect(r.unmapped.map((u) => u.why)).toEqual(["too-many"]);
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

describe("the forms that name nothing, and the Windows commands", () => {
  test("`~user/x`, `$HOME/x`, `${HOME}/x` and `%USERPROFILE%` name no place: said, never stored as a pattern that matches nothing", () => {
    const r = rules(["Read(~bob/x)", "Read($HOME/.ssh/**)", "Read(${HOME}/a)", "Read(%USERPROFILE%/a)", "Read(~/ok/**)"]);
    expect(r.held.map((h) => h.rule)).toEqual(["Read(~/ok/**)"]);
    expect(r.unmapped.map((u) => u.why)).toEqual(["user-form", "user-form", "user-form", "user-form"]);
    expect(r.unmapped[0]!.say).toContain("Read(~bob/x)");
    expect(r.unmapped[0]!.say).toContain("~/");
  });

  test("on Windows the shell holds the rules, so nothing says it does not; a pattern with no drive is said to hold inside the folders a command can write, and plugins are said not fenced", () => {
    const win = (user: string[]) => personReadRules({ user, userHome: "C:\\Users\\pat", sdkHome: "C:\\Users\\pat\\.moss\\sdk", os: "windows" });
    const w = win(["Read(~/a/**)", "Read(~/b/**)"]);
    // ~/ rules name their place: held wherever it points, so only the plugins' sentence is partial.
    expect(w.partial.map((p) => p.why)).toEqual(["plugins-unfenced"]);
    expect(w.partial.some((p) => /not held to them for bots yet|shell on Windows is not held/.test(p.say))).toBe(false);
    const d = win(["Read(**/.env)", "Read(~/a/**)", "Read(//C:/x/**/*.pem)"]);
    const pat = d.partial.filter((p) => p.why === "windows-pattern");
    expect(pat.map((p) => p.rule)).toEqual(["Read(**/.env)"]);
    expect(pat[0]!.say).toContain("only inside the folders they can write");
    expect(pat[0]!.say).toContain("a command another of your environments runs here");
    expect(rules(["Read(~/a/**)"], { os: "macos" }).partial.some((p) => p.why === "windows-pattern")).toBe(false);
    expect(rules([], { os: "windows" }).partial).toEqual([]);
    // A home called `pat (x)`: the place is the folder as it is (the runtime's mapping escaped the parentheses and its backslashes are separators too).
    const p = personReadRules({ user: ["Read(~/keys)", "Read(~/pre/**/*.key)"], userHome: "C:\\Users\\pat (x)", sdkHome: "C:\\Users\\pat (x)\\.moss\\sdk", os: "windows" });
    expect(p.literal).toEqual(["C:/Users/pat (x)/keys"]);
    expect(p.patterns).toEqual(["C:/Users/pat (x)/pre/**/*.key"]);
  });

  test("five thousand rules past the cap are one sentence, not five thousand", () => {
    const r = rules(Array.from({ length: PERSON_READ_RULES_MAX + 4_000 }, (_, i) => `Read(~/f${i}/**)`));
    expect(r.held).toHaveLength(PERSON_READ_RULES_MAX);
    expect(r.unmapped).toHaveLength(1);
    expect(r.unmapped[0]!.say).toContain("and 3999 more rules");
  });
});

describe("personReadDenied: the one judge over a real path", () => {
  const dirs: string[] = [];
  const world = () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "br-judge-")));
    dirs.push(home);
    for (const [rel, text] of [["notes/diary.txt", "s"], ["private/a.txt", "s"], ["open/b.txt", "o"], ["open/.env", "s"], ["open/key.pem", "s"]] as const) {
      mkdirSync(join(home, rel, ".."), { recursive: true });
      writeFileSync(join(home, rel), text);
    }
    return home;
  };
  const judge = (home: string, user: string[], path: string, os: "macos" | "linux" = "macos") =>
    personReadDenied(path, personReadRules({ user, userHome: home, sdkHome: join(home, "sdk"), os }), { userHome: home, os });
  const done = () => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); };

  test("a literal place by its path, inside it, by a link to it, by `..`; a pattern by name in any folder and any case on macOS; the rest reads", () => {
    const home = world();
    try {
      symlinkSync(join(home, "notes"), join(home, "open", "linknotes"));
      const user = ["Read(~/notes/**)", "Read(~/private/a.txt)", "Read(**/.env)", "Read(*.pem)"];
      for (const p of [join(home, "notes", "diary.txt"), join(home, "notes"), join(home, "private", "a.txt"), join(home, "open", "linknotes", "diary.txt"), join(home, "open", "..", "notes", "diary.txt"), join(home, "open", ".env"), join(home, "open", ".ENV"), join(home, "open", "key.pem"), join(home, "NOTES", "DIARY.TXT"), join(home, "notes", "new-later.txt")]) {
        expect([p, judge(home, user, p) !== undefined]).toEqual([p, true]);
      }
      for (const p of [join(home, "open", "b.txt"), join(home, "open"), home, join(home, "open", ".env.example"), join(home, "private", "other.txt")]) {
        expect([p, judge(home, user, p)]).toEqual([p, undefined]);
      }
    } finally { done(); }
  });

  test("a hard link to a ruled-out FILE is the same file: refused by identity, whatever its name or folder", () => {
    const home = world();
    try {
      linkSync(join(home, "private", "a.txt"), join(home, "open", "hard.txt"));
      expect(judge(home, ["Read(~/private/a.txt)"], join(home, "open", "hard.txt"))).toBe("Read(~/private/a.txt)");
      // A hard link into a ruled-out FOLDER from outside is a second name outside it: only the file's own rule or its pattern can name it.
      expect(judge(home, ["Read(~/private/**)"], join(home, "open", "hard.txt"))).toBeUndefined();
    } finally { done(); }
  });

  test("no rules, none held with a path, or a bare Read: nothing is judged", () => {
    const home = world();
    try {
      expect(personReadDenied(join(home, "notes", "diary.txt"), undefined, { userHome: home })).toBeUndefined();
      expect(judge(home, [], join(home, "notes", "diary.txt"))).toBeUndefined();
      expect(judge(home, ["Read"], join(home, "notes", "diary.txt"))).toBeUndefined();
    } finally { done(); }
  });
});

test("a Windows home is spelled with the filesystem-root anchor before its drive (`//C:\\…`), never the inert single slash", () => {
  const r = personReadRules({ user: ["Read(~/notes/**)", "Read(~)"], userHome: "C:\\Users\\pat", sdkHome: "C:\\Users\\pat\\.moss\\sdk", os: "windows" });
  expect(r.held.map((h) => h.held.startsWith("Read(//C:"))).toEqual([true, true]);
  expect(r.held[0]!.held).toContain("/notes/**");
});

describe("Windows spellings", () => {
  test("a regex whose fixed prefix has the escaped backslashes of a Windows real path matches the forward-slash spelling the judge tests", () => {
    // What the runtime's own split gives for `~/notes/*.txt` on a Windows home (its prefix is the folder as realpath spells it).
    const source = "^C:\\\\Users\\\\pat\\\\notes/[^/]*\\.txt(/.*)?$";
    const rewritten = windowsRegexSource(source);
    expect(rewritten).toBe("^C:/Users/pat/notes/[^/]*\\.txt(/.*)?$");
    const re = new RegExp(rewritten, "i");
    const asked = (p: string) => patternForms(p, "windows").some((f) => re.test(f));
    expect(asked("C:\\Users\\pat\\notes\\diary.txt")).toBe(true);
    expect(asked("c:\\users\\PAT\\Notes\\DIARY.TXT")).toBe(true);
    expect(asked("C:\\Users\\pat\\notes\\diary.md")).toBe(false);
    expect(asked("C:\\Users\\pat\\other\\diary.txt")).toBe(false);
    // Other escapes stay: the dot, the group.
    expect(windowsRegexSource("^/(.*/)?\\.env(/.*)?$")).toBe("^/(.*/)?\\.env(/.*)?$");
  });

  test("a name as NTFS opens it: a stream suffix, trailing dots and spaces fall away before a pattern is tested", () => {
    const re = new RegExp(windowsRegexSource("^/(.*/)?\\.env(/.*)?$"), "i");
    const asked = (p: string) => patternForms(p, "windows").some((f) => re.test(f));
    for (const p of ["C:\\h\\open\\.env", "C:\\h\\open\\.env::$DATA", "C:\\h\\open\\.env:stream", "C:\\h\\open\\.env. ", "C:\\h\\open\\.ENV"]) expect([p, asked(p)]).toEqual([p, true]);
    expect(asked("C:\\h\\open\\.env.example")).toBe(false);
    // The drive keeps its colon.
    expect(patternForms("C:\\h\\a", "windows")).toContain("C:/h/a");
    expect(patternForms("/h/.env", "linux")).toEqual(["/h/.env"]);
  });

  test("`~\\notes\\**` and `C:\\Users\\pat\\x` are the places they say; on other systems a backslash stays an escape", () => {
    const r = personReadRules({ user: ["Read(~\\notes\\**)", "Read(C:\\Users\\pat\\keys\\id_*)"], userHome: "C:\\Users\\pat", sdkHome: "C:\\Users\\pat\\.moss\\sdk", os: "windows" });
    expect(r.unmapped).toEqual([]);
    expect(r.held[0]!.held.startsWith("Read(//C:")).toBe(true);
    expect(r.held[0]!.held).toContain("/notes/**");
    expect(r.held[1]!.held).toBe("Read(//C:/Users/pat/keys/id_*)");
  });
});

describe("a home the runtime cannot map back to the real folder is SAID, never silently left open", () => {
  test("a backslash or a trailing space in the home has no spelling the runtime maps right: the odd-name sentence is given; an ordinary odd name is held and not said", () => {
    for (const home of ["/Users/Jo\\x", "/Users/pat "]) {
      const r = personReadRules({ user: ["Read(~/notes/**)"], userHome: home, sdkHome: `${home}/.moss/sdk`, os: "macos" });
      expect([home, r.partial.map((p) => p.why)]).toEqual([home, ["odd-name"]]);
    }
    for (const home of ["/Users/Jo (Work)", "/Users/Jo [x]", "/Users/Jo ^ $ x", "/Users/Jo + | x"]) {
      const r = personReadRules({ user: ["Read(~/notes/**)", "Read(~/keys/id_*)"], userHome: home, sdkHome: `${home}/.moss/sdk`, os: "macos" });
      expect([home, r.partial.map((p) => p.why)]).toEqual([home, []]);
    }
  });
});

describe("a file's identity keeps all its bits", () => {
  test("two sibling files whose numbers differ only above 2^53 are told apart, and a file's own name for it is the same", () => {
    const big = 2n ** 60n;
    const stat = (p: string, o: { bigint: true }) => {
      expect(o.bigint).toBe(true);
      return { isFile: () => !p.endsWith("dir"), dev: 7n, ino: p.endsWith("secret.txt") ? big : p.endsWith("f.txt") ? big + 1n : 5n };
    };
    expect(identOf("/p/secret.txt", stat)).not.toBe(identOf("/p/f.txt", stat));
    expect(identOf("/p/secret.txt", stat)).toBe(identOf("/p/secret.txt", stat));
    expect(identOf("/p/dir", stat)).toBeUndefined();
    expect(identOf("/p/gone", () => { throw new Error("ENOENT"); })).toBeUndefined();
  });

  test("a rule's file is refused and its sibling is read, by identity as by name", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "moss-ident-")));
    try {
      writeFileSync(join(dir, "secret.txt"), "s");
      writeFileSync(join(dir, "f.txt"), "f");
      linkSync(join(dir, "secret.txt"), join(dir, "other-name"));
      const r = personReadRules({ user: ["Read(~/secret.txt)"], userHome: dir, sdkHome: join(dir, "sdk") });
      const o = { userHome: dir };
      expect(personReadDenied(join(dir, "secret.txt"), r, o)).toBeDefined();
      expect(personReadDenied(join(dir, "other-name"), r, o)).toBeDefined();
      expect(personReadDenied(join(dir, "f.txt"), r, o)).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
