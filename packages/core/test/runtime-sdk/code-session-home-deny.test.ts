// A coding session's Bash meets the MOSS home's default-deny (the owner's November 6 ruling, #347's review): what the
// spawn is sent (`childSandboxConfigFor`) reads the runtime's store but of its `projects/` only the session's own
// entries, the plugin views but of `cache/runs/` only its own run folder, the installed plugins, its own outputs and its
// working directories; never a config copy that carries keys, the bots' data, or the sessions' logs. Agent runtime 0.0.94:
// the home is one deny and these folders are allowed in it, so a sibling made later is denied from the start.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compatibilityKeys } from "@waifucave/clover-agent-sdk";
import { childSandboxConfigFor, codeSessionHomeWriteDenies, codeSessionOwnWritePlaces, codeSessionProjectKeys, homeAllowsLeftOut, sandboxBindModeLine, settingsAdditionalDirectories, shellLeftOutNote, workDirInHomeRefusal } from "../../src/runtime-sdk/mode-options";
import { deniedBy as deniedWithAllowsWrite, deniedWithAllows } from "../helpers/sandbox-glob";
import { sessionScratchDir } from "../../src/bots/paths";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};

function setup() {
  const h = temp("moss-code-home-deny-");
  const cwd = temp("moss-code-home-deny-cwd-");
  const key = compatibilityKeys(cwd).transcriptProjectKey;
  for (const d of ["sessions", "sdk/skills/a", `sdk/projects/${key}/memory`, "sdk/projects/-other-project", "sdk/plugins/p", "cache/runs/run-own", "cache/runs/run-other", "cache/views/v", "plugins/pack",
    "outputs/s_1", "outputs/s_2", "bots/pack--luna/memory", "scratch/pack--luna", "transcripts/pack--luna", "transcripts/_", "work/project", "work/other"]) mkdirSync(join(h, d), { recursive: true });
  writeFileSync(join(h, "secrets.enc"), "x");
  const fs = childSandboxConfigFor(h, cwd, [join(h, "work", "project")], { outputsDir: join(h, "outputs", "s_1"), runDir: join(h, "cache", "runs", "run-own") }).filesystem!;
  return { h, cwd, key, list: fs.denyRead ?? [], allow: fs.allowRead ?? [] };
}
/** Whether the runtime (0.0.94) refuses a read of `path` under the session's deny and allow lists. */
const deniedBy = (list: readonly string[], path: string, allow: readonly string[] = []) => deniedWithAllows(list, allow, path);

describe("a coding session's Bash sandbox (childSandboxConfigFor)", () => {
  test("its own store entries, run folder, outputs and working directories are readable", () => {
    const { h, key, list, allow } = setup();
    // Linux (ruling A): of an own key only its memory/ (its transcripts are left under the mask).
    if (process.platform === "linux") expect(deniedBy(list, join(h, `sdk/projects/${key}/s.jsonl`), allow)).toBe(true);
    for (const p of [`sdk/projects/${key}/memory/MEMORY.md`, ...(process.platform === "linux" ? [] : [`sdk/projects/${key}/s.jsonl`]), "sdk/projects/_global/memory/M.md", "sdk/projects/_assistant/memory/M.md", "sdk/plugins/p/skills/x/SKILL.md",
      "sdk/skills/a/run.sh", "cache/runs/run-own/settings.json", "cache/runs/run-own/plugins/x", "cache/views/v/SKILL.md", "plugins/pack/moss.json", "outputs/s_1/r.md", "work/project/a.ts"]) {
      expect([p, deniedBy(list, join(h, p), allow)]).toEqual([p, false]);
    }
  });

  test("another session's transcript, run folder and outputs are refused (S1); one made after the spawn by the same list", () => {
    const { h, list, allow } = setup();
    for (const p of ["sdk/projects/-other-project/s.jsonl", "cache/runs/run-other/settings.json", "outputs/s_2/r.md", "work/other/x"]) {
      expect([p, deniedBy(list, join(h, p), allow)]).toEqual([p, true]);
    }
    // Made after this spawn's list was built: denied by that very list (a command already running can't read it).
    for (const d of ["sdk/projects/-later-project", "cache/runs/run-later", "outputs/s_9"]) mkdirSync(join(h, d), { recursive: true });
    for (const p of ["sdk/projects/-later-project/s.jsonl", "cache/runs/run-later/x", "outputs/s_9/r.md"]) expect([p, deniedBy(list, join(h, p), allow)]).toEqual([p, true]);
  });

  test("the config copies that carry keys are refused, its own run folder's and a staging root's included (the blocker)", () => {
    const { h, list, allow } = setup();
    for (const p of ["cache/runs/run-own/.moss.json", "cache/runs/run-other/.moss.json", "cache/runs/run-own/.claude.json", "cache/runs/run-own/.credentials.json",
      "cache/runs/run-own/backups/.claude.json.backup.1", "cache/runs/run-own/nested/deeper/.moss.json", "sdk/.moss.json"]) {
      expect([p, deniedBy(list, join(h, p), allow)]).toEqual([p, true]);
    }
    for (const f of [".moss.json", ".claude.json", ".credentials.json", "backups/x"]) {
      const staged = join(tmpdir(), "claude-resume-0000", f);
      expect([f, deniedBy(list, staged, allow) || deniedBy(list, join(realpathSync(tmpdir()), "claude-resume-0000", f), allow)]).toEqual([f, true]);
    }
  });

  test("its own run folder's MCP list is denied by its exact name, so the runtime still loads it (a link to it isn't named)", () => {
    const h = temp("moss-code-own-mcp-");
    const runDir = join(h, "cache", "runs", "run-own");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, ".moss.json"), "{}");
    symlinkSync("./.moss.json", join(runDir, ".claude.json"));
    const list = childSandboxConfigFor(h, null, [], { runDir }).filesystem?.denyRead ?? [];
    expect(list).toContain(join(runDir, ".moss.json"));
    expect(list).not.toContain(join(runDir, ".claude.json"));
    // No pattern names the top-level file too (the agent SDK's own read wants the exact denial alone).
    expect(list.filter((e) => /[*?]/.test(e) && deniedBy([e], join(runDir, ".moss.json")))).toEqual([]);
  });

  test("the bots' data, the sessions' logs and the secrets file are refused", () => {
    const { h, list, allow } = setup();
    for (const p of ["bots/pack--luna/memory/MEMORY.md", "scratch/pack--luna/x", "transcripts/pack--luna/b.ndjson", "transcripts/_/s_1.ndjson", "sessions/s_1.jsonl",
      "secrets.enc", "secrets.key.cred", "run/core.sock", "runtimes/bin/winter"]) {
      expect([p, deniedBy(list, join(h, p), allow)]).toEqual([p, true]);
    }
  });

  test("before the run folder is built, every run folder is refused", () => {
    const { h, cwd } = setup();
    const fs = childSandboxConfigFor(h, cwd).filesystem!;
    const list = fs.denyRead ?? [];
    expect(deniedBy(list, join(h, "cache", "runs", "run-own", "settings.json"), fs.allowRead)).toBe(true);
    expect(deniedBy(list, join(h, "cache", "views", "v", "SKILL.md"), fs.allowRead)).toBe(false);
  });

  test("cheap for the runtime: the home's denials are literal paths, never per-letter globs (each glob is a Seatbelt regex)", () => {
    const { h, cwd } = setup();
    const own = { outputsDir: join(h, "outputs", "s_1"), runDir: join(h, "cache", "runs", "run-own") };
    for (let i = 0; i < 1000; i++) {
      mkdirSync(join(h, "outputs", `s_${i.toString(16).padStart(12, "0")}`));
      mkdirSync(join(h, "cache", "runs", `r-${i}`));
      mkdirSync(join(h, "sdk", "projects", `-p-${i}`));
    }
    const fs = childSandboxConfigFor(h, cwd, [], own).filesystem!;
    const list = fs.denyRead!;
    // Only the fixed config-copy globs (staging roots, run folders) and the any-depth project fence's: none per session or
    // per letter, whatever the home holds (#347's merge-queue failure: hundreds of them made `session.setPolicy` slow).
    const globsInHome = list.filter((e) => e.startsWith(`${h}/`) && /[[]/.test(e.slice(h.length)));
    expect(globsInHome).toEqual([]);
    expect(list.filter((e) => /[*?[]/.test(e)).length).toBeLessThan(40);
    // Every one of those sessions' folders is refused.
    for (const p of ["outputs/s_0000000003e7/r.md", "cache/runs/r-999/x", "sdk/projects/-p-999/s.jsonl"]) expect([p, deniedBy(list, join(h, p), fs.allowRead)]).toEqual([p, true]);
    // One deny for the home and its few allows, whatever it holds: no entry per session.
    expect(list.filter((e) => e.startsWith(join(h, "outputs")) || e.startsWith(join(h, "cache", "runs", "r-")))).toEqual([]);
  });

  test("the session's project keys: its transcripts' and its memory's, and the shared buckets", () => {
    const cwd = temp("moss-code-keys-");
    const k = compatibilityKeys(cwd);
    expect(codeSessionProjectKeys(cwd)).toEqual(expect.arrayContaining(["_global", "_assistant", k.transcriptProjectKey, k.memoryProjectKey]));
  });
});

describe("what a session and `moss doctor` are told about the bind mode", () => {
  test("homeAllowsLeftOut: in path-recheck with the user's home as the working directory, every allow; elsewhere none", () => {
    const { h } = setup();
    const own = { outputsDir: join(h, "outputs", "s_1"), runDir: join(h, "cache", "runs", "run-own") };
    const parentOfHome = join(h, "..");
    expect(homeAllowsLeftOut(h, parentOfHome, [], own, "path-recheck").length).toBeGreaterThan(0);
    expect(homeAllowsLeftOut(h, parentOfHome, [], own, "descriptor")).toEqual([]);
    expect(homeAllowsLeftOut(h, "/repo-elsewhere", [], own, "path-recheck")).toEqual([]);
  });
  test("sandboxBindModeLine names the mode and, for path-recheck, the cause", () => {
    expect(sandboxBindModeLine("descriptor", "linux")).toContain("descriptor");
    expect(sandboxBindModeLine("path-recheck", "linux")).toContain("without the 2024 security update");
    expect(sandboxBindModeLine(null, "linux")).toContain("no bubblewrap");
    expect(sandboxBindModeLine(null, "darwin")).toContain("Seatbelt");
  });
});

describe("a working directory in MOSS's own folder (workDirInHomeRefusal) and what a session may write there", () => {
  test("refused at or inside the home, but the session's OWN scratch; another's scratch too; holding it is fine; a fenced item is never an own place", () => {
    const h = temp("moss-workdir-home-");
    const me = { id: "s_1" };
    const mine = sessionScratchDir(h, me);
    const botMine = sessionScratchDir(h, { id: "s_2", bot: "pack/luna" });
    for (const d of ["levels", "plugins-state", "bots/x", "credentials"]) mkdirSync(join(h, d), { recursive: true });
    for (const d of [mine, botMine, sessionScratchDir(h, { id: "s_3" })]) mkdirSync(d, { recursive: true });
    // Refused: the home, its places, another session's scratch, a bot's scratch for a session not that bot's, and
    // any scratch when the caller doesn't say whose session it is.
    for (const d of [h, join(h, "levels"), join(h, "plugins-state"), join(h, "bots", "x"), join(h, "credentials"), sessionScratchDir(h, { id: "s_3" }), botMine]) {
      expect([d, workDirInHomeRefusal(h, [d], me) !== undefined]).toEqual([d, true]);
    }
    expect(workDirInHomeRefusal(h, [mine])).toBeDefined();
    // Allowed: its own scratch (and inside it), a bot's session in its bot's, a folder holding the home, elsewhere.
    for (const d of [mine, join(mine, "sub"), join(h, ".."), "/elsewhere"]) expect([d, workDirInHomeRefusal(h, [d], me)]).toEqual([d, undefined]);
    expect(workDirInHomeRefusal(h, [botMine], { id: "s_2", bot: "pack/luna" })).toBeUndefined();
    expect(workDirInHomeRefusal(h, [botMine], { id: "s_2", bot: "pack/nova" })).toBeDefined();
    // A link to the home is judged where it leads.
    const l = join(temp("moss-workdir-link-"), "l");
    symlinkSync(join(h, "levels"), l);
    expect(workDirInHomeRefusal(h, [l], me)).toBeDefined();
    const own = codeSessionOwnWritePlaces(h, join(h, "levels"), [join(h, "credentials"), mine, botMine], { outputsDir: join(h, "outputs", "s_1"), session: me });
    expect(own).toContain(mine);
    expect(own).not.toContain(botMine);
    expect(own).toContain(join(h, "outputs", "s_1"));
    expect(own).not.toContain(join(h, "levels"));
    expect(own).not.toContain(join(h, "credentials"));
  });

  test("the home's write denies are drawn whatever the working directories say (a root the lists don't name finds them)", () => {
    const h = temp("moss-workdir-always-");
    mkdirSync(join(h, "levels"));
    const fs = childSandboxConfigFor(h, "/elsewhere-repo", []).filesystem!;
    expect(deniedWithAllowsWrite(fs.denyWrite ?? [], join(h, "levels", "x"))).toBe(true);
    // macOS: by the live patterns. Linux: outputs/ is under the read mask (a name there lands in the tmpfs), so the
    // write denies name only what is bound back real.
    if (process.platform !== "linux") expect(deniedWithAllowsWrite(fs.denyWrite ?? [], join(h, "outputs", "s_9", "r.md"))).toBe(true);
  });
});

describe("the home's write denies stay few, for a realistic home on each system (a bound per system)", () => {
  // Linux: literal denies only (the per-command walk expands any pattern), at most 200. macOS: the live patterns, no
  // walk; measured 276 for a session in /Users/alex and 398 one level deeper (the two project keys' complements):
  // at most 600.
  const bound = { linux: 200, darwin: 600 } as const;
  test("a session in /Users/alex or /Users/alex/code/my-project (home /Users/alex/.moss)", () => {
    const home = "/Users/alex/.moss";
    const own = { outputsDir: join(home, "outputs", "s_0123456789ab") };
    for (const cwd of ["/Users/alex", "/Users/alex/code/my-project"]) {
      for (const platform of ["darwin", "linux"] as const) {
        const n = codeSessionHomeWriteDenies(home, cwd, [], own, platform).length;
        expect([cwd, platform, n <= bound[platform]]).toEqual([cwd, platform, true]);
      }
    }
  });
});

describe("what the model and the person are told when the shell can't use the session's own folders (shellLeftOutNote)", () => {
  test("present in path-recheck with the home in the working directory; absent by descriptor, elsewhere, or off Linux", () => {
    const h = temp("moss-leftout-note-");
    mkdirSync(join(h, "outputs", "s_1"), { recursive: true });
    const own = { outputsDir: join(h, "outputs", "s_1") };
    const parent = join(h, "..");
    const note = shellLeftOutNote(homeAllowsLeftOut(h, parent, [], own, "path-recheck"), own.outputsDir);
    expect(note).toBeDefined();
    expect(note!.model).toContain("Use the Read tool there; write only in your outputs folder");
    expect(note!.model).toContain(own.outputsDir);
    expect(note!.notice.kind).toBe("shell-own-folders-unavailable");
    expect(note!.notice.text).toContain("update bubblewrap");
    expect(shellLeftOutNote(homeAllowsLeftOut(h, parent, [], own, "descriptor"))).toBeUndefined();
    expect(shellLeftOutNote(homeAllowsLeftOut(h, "/repo-elsewhere", [], own, "path-recheck"))).toBeUndefined();
    expect(shellLeftOutNote(homeAllowsLeftOut(h, parent, [], own, null))).toBeUndefined();
    // A settings tier's additionalDirectories that holds the home makes it a write root too: the note fires with the
    // working directory elsewhere.
    expect(shellLeftOutNote(homeAllowsLeftOut(h, "/repo-elsewhere", [], own, "path-recheck", [parent]))).toBeDefined();
  });

  test("the settings tiers' additionalDirectories as the runtime takes them (settingsAdditionalDirectories)", () => {
    expect(settingsAdditionalDirectories({ permissions: { additionalDirectories: ["~", "~/code", "/abs", "rel", 3] } }, "/u/me")).toEqual(["/u/me", "/u/me/code", "/abs"]);
    expect(settingsAdditionalDirectories(undefined)).toEqual([]);
    expect(settingsAdditionalDirectories({ permissions: {} })).toEqual([]);
  });
});
