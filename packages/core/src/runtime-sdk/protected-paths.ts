// WS-21 (spec §7.1, §7.2): the paths a tool may not simply write (or read), decided in the daemon and
// enforced from one PreToolUse hook on both legs (`hooks.ts`'s `pathFenceHook`) plus the approval
// bridge (`approval-bridge.ts` (5e)).
//
// PROTECTED (§7.2) — instructions the runtimes load into every future session: ANY project's
// `.moss/{skills,commands,rules,output-styles}/**` at any depth, trusted or not (review C1 — the spec
// names the trusted project's; a later session loads a subdirectory's, and an untrusted project's once
// trusted), `sdk/{skills,commands,rules,output-styles}/**` and `sdk/MOSS.md`. A write is a card in code and dispatch under every policy (but `dont-ask`, which declines it) and a typed deny in chat.
// Three layers at once: this hook's `ask`, the router's flag-layer `permissions.ask` rules (the same
// set, `protectedPathRules`), and the bridge, which never auto-allows one.
//
// STORE (§7.1) — `sdk/projects/**` is the runtimes' own transcript store: a tool never writes it,
// except each project's `memory/` directory, which is the model's MEMDIR.
//
// READ (§7.1) — `sdk/.moss.json` (the user's MCP servers, whose stdio `env` may carry a key) and
// the generated `.moss.json`/`.claude.json`/`.credentials.json` of any run folder or claude staging
// root.
//
// The sdk tier is anchored at `sdkHomeFor(home)` — `<home>/sdk`, literally the router's `sdkHome` — not
// at `storeHomeFor(home)`: the set is the router's, and on a build whose router applies no run home
// the store still lives at `<home>` and nothing loads `<home>/sdk/skills` (DECISION 11).
import { UNJUDGEABLE, foldedSpelling } from "../fence/spelling";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { canonicalizeForWrite, resolveLeafSymlinks, sdkHomeFor } from "../agent/paths";
import type { Mode as SessionMode } from "../agent/tools/registry";
import { RESUME_STAGING_PREFIX } from "./host";
import { WRITE_CLASS_TOOL_NAMES, homeFenceTarget, writeTargetPathsIn } from "./control-plane";
import { fsRootAnchored, persistencePaths } from "./mode-options";
import { PROTECTED_ITEM_DIRS } from "./host";
import { projectWalk } from "./project-walk";
import { PROJECT_DIR_NAMES } from "../old-names";

export { projectWalk, persistencePaths };

/** The instructions file the sdk tier protects (the router's `brand.instructionsFile`). A project's own
 *  `<root>/MOSS.md` is deliberately NOT protected — claude treats `CLAUDE.md` as ordinary. */
export const SDK_INSTRUCTIONS_FILE = "MOSS.md";
/** The project dot-dir (the router's `brand.projectDirName`). */
export const PROJECT_DIR_NAME = ".moss";

/**
 * Spec §7.2's protected set in claude's ABSOLUTE rule spelling (`//` + the absolute path; a subtree is
 * `<dir>/**`), in the router's order: the four sdk item dirs, `sdk/MOSS.md`, then — for a trusted
 * project only — the four `.moss/` item dirs of every directory on the project walk from `walk.cwd`
 * (nearest first; L2 fix round 1, I2), or of the root alone when no walk is given. Built with the
 * daemon's own `fsRootAnchored` (ruling 2).
 *
 * INTERNAL TARGETS, NEVER WRITTEN AS RULES (round 4, minor 4): the daemon's own gate reads these back to
 * absolute paths (`targetsOf`) and compares paths, so they stay LITERAL — no `escapeRulePath`. The ask rules
 * a child receives are the router's (`protectedPathRules`, any depth, every path escaped).
 */
export function protectedPathsFor(home: string, trustedProjectRoot: string | null, walk?: { cwd: string; userHome?: string }): string[] {
  const sdk = sdkHomeFor(home);
  const out: string[] = PROTECTED_ITEM_DIRS.map((kind) => `${fsRootAnchored(join(sdk, kind))}/**`);
  out.push(fsRootAnchored(join(sdk, SDK_INSTRUCTIONS_FILE)));
  // The #301 review's ruling: where a file runs outside any sandbox at the next shell, login or SSH session, and the
  // coding agents' own sandbox settings. Each is held as a subtree (a file's subtree is the file).
  for (const p of persistencePaths(walk?.userHome ?? homedir())) out.push(`${fsRootAnchored(p)}/**`);
  if (trustedProjectRoot !== null) {
    const dirs = walk === undefined ? [trustedProjectRoot] : projectWalk(walk.cwd, trustedProjectRoot, walk.userHome ?? homedir());
    for (const dir of dirs) {
      for (const name of PROJECT_DIR_NAMES) for (const kind of PROTECTED_ITEM_DIRS) out.push(`${fsRootAnchored(join(dir, name, kind))}/**`);
    }
  }
  return out;
}

/** The anchored rules back to absolute targets: `//x/**` → the directory `/x`, `//x` → the file `/x`. */
function targetsOf(rules: readonly string[]): { dirs: string[]; files: string[] } {
  const dirs: string[] = [];
  const files: string[] = [];
  for (const rule of rules) {
    const abs = rule.startsWith("//") ? rule.slice(1) : rule;
    if (abs.endsWith("/**")) dirs.push(abs.slice(0, -3));
    else files.push(abs);
  }
  return { dirs, files };
}

/**
 * Review C1: every project's protected item directories, as path SEGMENTS matched at ANY depth and
 * regardless of trust — `<anything>/.moss/{skills,commands,rules,output-styles}/…`. The router loads the
 * `.moss/` items of every directory on a LATER session's walk (a subdirectory the model writes into
 * today, a sibling package, a project the user trusts tomorrow), so protecting only this session's walk
 * left an auto-approved write that a later session loads. The same any-depth shape `PROJECT_FENCED_SEGMENTS`
 * gives `.moss/agents`. (`protectedPathsFor` keeps the router's literal set — its ask rules are the
 * router's to widen.)
 */
export const PROTECTED_PROJECT_SEGMENTS: readonly string[] = PROJECT_DIR_NAMES.flatMap((name) => PROTECTED_ITEM_DIRS.map((kind) => `${name}/${kind}/`));

/** The first protected path a write-class call names, raw spelling as the call gave it. */
function protectedHit(input: unknown, cwd: string, rules: readonly string[]): string | undefined {
  const fence = { ...targetsOf(rules), segments: PROTECTED_PROJECT_SEGMENTS };
  for (const p of writeTargetPathsIn(input)) {
    if (homeFenceTarget(p, cwd, fence)) return p;
  }
  return undefined;
}

export type ProtectedWriteDecision = { decision: "ask" } | { decision: "deny"; reason: string } | null;

/**
 * Spec §7.2 for one call: `null` when the call is not a write-class tool naming a protected path;
 * otherwise `ask` in code and dispatch (under EVERY policy — the hook sees none, which is the point:
 * accept-edits and bypass reach this line exactly like ask does; dispatch respects its policy like code since
 * the user ruling of 2026-10-17) and a typed deny in chat. A dispatch CHILD is a code session: its `ask`
 * reaches the bridge, which raises the card and relays it to its coordinator.
 *
 * Matched case-folded on the raw AND the canonical spelling of both the target and each protected path
 * (a write through a link into `.moss/skills`, or a realpath'd home), like the control-plane fence —
 * and, review C1, any project's `.moss/<kind>/` at any depth whatever `ctx.protected` names.
 */
export function protectedWriteDecision(
  toolName: string,
  input: unknown,
  ctx: { mode: SessionMode; protected: readonly string[]; cwd?: string },
): ProtectedWriteDecision {
  if (!WRITE_CLASS_TOOL_NAMES.has(toolName)) return null;
  const hit = protectedHit(input, ctx.cwd ?? "", ctx.protected);
  if (hit === undefined) return null;
  if (ctx.mode === "code" || ctx.mode === "dispatch") return { decision: "ask" };
  return { decision: "deny", reason: protectedWriteDeniedMessage(toolName, hit, ctx.mode) };
}

export function protectedWriteDeniedMessage(toolName: string, path: string, mode: string): string {
  return `${toolName} was not run — ${path} is a protected path (skills, commands, rules, output styles and MOSS.md are loaded into every future session; shell start files, login items and coding agents' settings run or apply outside the sandbox later), and a write to one needs the user's approval, which a ${mode} session never asks for.`;
}

/** Every spelling of a directory this module compares against: literal and realpath, lowercased. */
function spellings(dir: string, folders?: Map<string, string>): string[] {
  const out = new Set<string>([foldedSpelling(resolve(dir))]);
  // The real path where it is there, else its nearest folder's with the rest after it. `folders`: what one question has read.
  try { out.add(foldedSpelling(canonicalizeForWrite(resolve(dir), folders === undefined ? {} : { folders }))); } catch { /* the literal spelling stands */ }
  return [...out];
}

/** A target's raw and canonical spellings, lowercased. */
function targetSpellings(path: string, cwd: string): string[] {
  const raw = isAbsolute(path) ? resolve(path) : resolve(cwd || "/", path);
  const out = new Set<string>([foldedSpelling(raw)]);
  try { out.add(foldedSpelling(canonicalizeForWrite(resolveLeafSymlinks(raw)))); } catch { /* the raw spelling is still tested */ }
  return [...out];
}

/**
 * The MOSS home is MOSS's own folder: a session's write-class tools (Write, Edit, NotebookEdit, and the rest
 * `WRITE_CLASS_TOOL_NAMES` names) write nothing in it but the session's own places (`own`: its outputs folder, its own
 * project keys' memory folders, a working directory of its own inside the home), at every level and from every working
 * directory (lane XC's trace: before this, at fully automatic a Write reached `levels/`, `plugins-state/`,
 * `connectors/`, `devices/`, `credentials/`, `user-layers/`, `transcripts/` and every bot's folder). The protected
 * kinds (`protected`: skills, commands, rules, output styles, MOSS.md) are left to their card
 * (`protectedWriteDecision`). Judged on every spelling of the target (literal, links resolved, case folded) against
 * every spelling of the home; a target that can't be judged is refused. Returns the refusal, or `undefined`.
 */
export function homeWriteDenial(toolName: string, input: unknown, ctx: { home: string; cwd?: string; own: readonly string[]; protected: readonly string[] }): string | undefined {
  if (!WRITE_CLASS_TOOL_NAMES.has(toolName)) return undefined;
  const homes = spellings(ctx.home);
  // The allow side (own places, and the protected kinds that get a card instead of a refusal) compared in the file
  // system's own case: folded only on macOS and Windows (case-insensitive, as `pathKey` does for write roots), so on
  // Linux a write to `OUTPUTS/s_1` isn't the own `outputs/s_1`, another project's key differing only by case isn't
  // this session's memory, and `sdk/SKILLS/x` is refused, not carded.
  const fold = process.platform === "darwin" || process.platform === "win32";
  const exact = (p: string): string[] => { const out = new Set([resolve(p)]); try { out.add(realpathSync(p)); } catch { /* not there */ } try { out.add(canonicalizeForWrite(resolve(p))); } catch { /* ditto */ } return [...out]; };
  const own = fold ? ctx.own.flatMap((o) => spellings(o)) : ctx.own.flatMap(exact);
  const ownTargets = (p: string): string[] => {
    if (fold) return targetSpellings(p, ctx.cwd ?? "");
    const raw = isAbsolute(p) ? resolve(p) : resolve(ctx.cwd || "/", p);
    const out = new Set([raw]);
    try { out.add(canonicalizeForWrite(resolveLeafSymlinks(raw))); } catch { /* the raw spelling stands */ }
    return [...out];
  };
  const { dirs, files } = targetsOf(ctx.protected);
  const folders = new Map<string, string>();
  const allowSpell = (p: string): string[] => (process.platform === "darwin" || process.platform === "win32" ? spellings(p, folders) : (() => { const out = new Set([resolve(p)]); try { out.add(realpathSync(p)); } catch { /* not there */ } return [...out]; })());
  // Asked only of a target inside the home: a write anywhere else reads none of their real paths here.
  let read: { d: string; dir: boolean }[] | undefined;
  const prot = () => (read ??= [...dirs.flatMap(allowSpell).map((d) => ({ d, dir: true })), ...files.flatMap(allowSpell).map((d) => ({ d, dir: false }))]);
  const under = (t: string, d: string) => t === d || t.startsWith(`${d}/`);
  for (const p of writeTargetPathsIn(input)) {
    for (const t of targetSpellings(p, ctx.cwd ?? "")) {
      if (t === UNJUDGEABLE) return `${toolName} was not run — ${p} is a spelling that can't be judged against MOSS's own folder, so it is refused.`;
      if (!homes.some((h) => under(t, h))) continue;
      // Own only when every spelling of the target lies in an own place.
      if (ownTargets(p).every((u) => own.some((o) => under(u, o)))) continue;
      if (ownTargets(p).every((u) => prot().some(({ d, dir }) => (dir ? under(u, d) : u === d)))) continue;
      const mine = ctx.own.length === 0 ? "nothing" : ctx.own.join(", ");
      return `${toolName} was not run — ${p} is inside MOSS's own folder (${ctx.home}), which this session's tools don't write; there it may write only ${mine}.`;
    }
  }
  return undefined;
}

/**
 * Spec §7.1's `sdk/projects/**` row, hook half: the runtimes' transcript store is written by the runtimes
 * only — a write-class tool naming anything at or under `<home>/sdk/projects` is denied in every mode and
 * under every policy, EXCEPT `<home>/sdk/projects/<key>/memory/**` (the MEMDIR the model maintains with
 * ordinary write/edit). Also (the table's last write row) anything inside a claude resume staging root
 * (`<tmp>/claude-resume-*`). Returns the denial message, or `undefined`.
 */
export function storeWriteDenial(toolName: string, input: unknown, ctx: { home: string; cwd?: string }): string | undefined {
  if (!WRITE_CLASS_TOOL_NAMES.has(toolName)) return undefined;
  const stores = spellings(join(sdkHomeFor(ctx.home), "projects"));
  const staging = spellings(tmpdir()).map((r) => new RegExp(`^${escapeRe(r)}/${escapeRe(RESUME_STAGING_PREFIX.toLowerCase())}[^/]*(/|$)`));
  for (const p of writeTargetPathsIn(input)) {
    for (const t of targetSpellings(p, ctx.cwd ?? "")) {
      // A claude resume staging root (spec §7.1's last write row): another generation's staged payload.
      if (t === UNJUDGEABLE) {
        return `${toolName} was not run — ${p} is a spelling that can't be judged against the runtimes' stores, so it is refused.`;
      }
      if (staging.some((re) => re.test(t))) {
        return `${toolName} was not run — ${p} is inside a claude resume staging root, which only the runtime writes.`;
      }
      for (const store of stores) {
        if (t !== store && !t.startsWith(`${store}/`)) continue;
        const rest = t.slice(store.length + 1).split("/");
        // `<key>/memory` and below: the model's own memory directory.
        if (rest.length >= 2 && rest[0] !== "" && rest[1] === "memory") continue;
        return `${toolName} was not run — ${p} is inside sdk/projects, the runtimes' own transcript store, which no tool writes (only each project's memory/ directory is yours to edit).`;
      }
    }
  }
  return undefined;
}

/** The read-class tools, both vocabularies, and the fields each names its target in. */
const READ_CLASS_TOOL_NAMES: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "read", "glob", "grep"]);
const READ_PATH_FIELDS = ["file_path", "path", "filePath"] as const;
/** The generated config files of a run folder or a claude staging root. */
const RUN_CONFIG_FILES = [".moss.json", ".claude.json", ".credentials.json"] as const;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Spec §7.1's read row, hook half: `sdk/.moss.json`, and `.moss.json`/`.claude.json`/`.credentials.json`
 * and (round 6) anything under `backups/` in any run folder (`<home>/cache/runs/<id>/`) or claude staging
 * root (`<tmp>/claude-resume-*`). A Grep ROOTED at a run folder or staging root itself, or at `<home>/sdk`
 * itself, is refused too — it would read them — and so is a Grep or Glob rooted in `backups/`; a search rooted
 * higher (the user's home, `/`) is not, which is the documented residual (the deny RULES cover the file
 * targets on both legs; claude's own Grep also honours them). Round 6: everything else in a staging root —
 * the model's own large tool outputs (`projects/<key>/<sid>/tool-results/`) above all — is readable.
 */
export function protectedReadDenial(toolName: string, input: unknown, ctx: { home: string; cwd?: string }): string | undefined {
  if (!READ_CLASS_TOOL_NAMES.has(toolName)) return undefined;
  if (typeof input !== "object" || input === null) return undefined;
  const rec = input as Record<string, unknown>;
  const targets = READ_PATH_FIELDS.map((f) => rec[f]).filter((v): v is string => typeof v === "string" && v !== "");
  if (targets.length === 0) return undefined;
  const sdkHomes = spellings(sdkHomeFor(ctx.home));
  const runsRoots = spellings(join(ctx.home, "cache", "runs"));
  const tmpRoots = spellings(tmpdir());
  const files = RUN_CONFIG_FILES.map(escapeRe).join("|");
  const containers = [
    ...runsRoots.map((r) => new RegExp(`^${escapeRe(r)}/[^/]+`)),
    ...tmpRoots.map((r) => new RegExp(`^${escapeRe(r)}/${escapeRe(RESUME_STAGING_PREFIX.toLowerCase())}[^/]*`)),
  ];
  const tool = toolName.toLowerCase();
  const isGrep = tool === "grep";
  for (const p of targets) {
    for (const t of targetSpellings(p, ctx.cwd ?? "")) {
      const denied = t === UNJUDGEABLE
        || sdkHomes.some((s) => t === `${s}/.moss.json`)
        || containers.some((c) => new RegExp(`${c.source}/((${files})$|backups(/|$))`).test(t))
        || (isGrep && (sdkHomes.includes(t) || containers.some((c) => new RegExp(`${c.source}/?$`).test(t))));
      if (denied) {
        return `${toolName} was not run — ${p} holds a runtime's generated configuration (MCP servers and their environment, account state), which no tool reads. ${basename(p) === ".moss.json" ? "Use `moss mcp list` to see the configured servers." : ""}`.trim();
      }
    }
  }
  return undefined;
}
