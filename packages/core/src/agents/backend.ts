// An ACP backend (spec §5.3 `agentBackends` with `protocol: "acp"`, §9.3 "Local placement"): the spine's
// `AgentBackend` for an agent that runs as a local process speaking ACP over stdio.
//
// * `detect` never trusts a command name on PATH (S5 edit 1: `agent` is both Cursor's and Grok's). It resolves the
//   program to its real path, runs its version command with an allow-listed environment and a time limit, matches the
//   output against the quirks' pattern, and on macOS verifies the code signature (`codesign --verify --strict`) with
//   a requirement naming the publisher's team, where the quirks name one.
// * `start` launches one contained process per delegation in the root folder (process/launch.ts), hands it the
//   bridge as its one stdio MCP server, and opens the ACP session (acp/session.ts). At read-only, an agent that acts
//   without asking starts in its read-only mode (`readOnlyMode`), or `start` refuses it; the manager switches a
//   running one at its next turn.
// * Its own sandbox (sandbox/admission.ts): `detect` reports `sandboxed: true` only where the backend's sandbox is
//   admitted for this OS and version, and `start` then writes the fenced set in the backend's own format into the
//   session's setup folder. Every other agent, and one outside its tested versions, starts only after the user's OK
//   (sandbox/oks.ts, asked by the manager).
import { codexGroupConfig, mergeCodexConfig } from "./bridge/attached";
import { spawn } from "node:child_process";
import { noteSpawned } from "../auth/moss-caller";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import type { Level, Os } from "@waifucave/moss-protocol";
import type { AgentPauseGate } from "./manager";
import type { McpSdkServerConfigWithInstance } from "@waifucave/clover-agent-sdk";
import type { AgentBackend, AgentDetection, AgentQuirks, AgentStartSpec, BridgeServer, UnopenedProgram } from "../contracts/agent-backend";
import type { Clock } from "../contracts/clock";
import { ContractError } from "../contracts/common";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pauseAfter } from "../platform/background-pause";
import { findOnPath } from "../platform/find-program";
import { FIRST_OPEN_SAY_MS, FIRST_OPEN_WAIT_MS, firstOpen, type FirstOpen } from "../platform/first-open";
import { afterLastWords } from "../platform/program-answer";
import { UserSelections } from "./acp/selections";
import { AcpAgentSession, type SavedOpening, type WireTap } from "./acp/session";
import { opensAt, type OpensOn } from "../fence/open-level";
import { ADMISSIONS, admissionFor, type SandboxAdmission } from "./sandbox/admission";
import type { PluginParts } from "./placement";
import type { StdioMcpServer } from "@waifucave/clover-agent-sdk/acp";
import { AgentJob } from "../platform/win-job";
import { programHash } from "./sandbox/oks";
import { programStart, startablePath } from "./program-path";
import { buildAgentEnv, spawnPlan, startContained, type AgentJobLike } from "./process/launch";
import { versionSatisfies } from "./version";
import { levelStartKey, type LevelModes } from "./level-modes";
import { runBounded, type ModelListDecl } from "./model-list";
import { SavedSessions, type SavedSessionsDecl } from "./saved-sessions";
import { adapterPin, type AdapterStore } from "./adapter/store";
import { adapterDeclinedLine, adapterFailedLine, type AdapterBackend, type AdapterDecl, type AdapterOffer, type AdapterPlaced, type AdapterStartFacts, type AdapterUse } from "./adapter/types";

export { versionSatisfies } from "./version";
import type { ProcessTableReader } from "./process/table";

/** How a backend's program is run: `program` resolved on PATH, `prefixArgs` before both the version arguments and
 *  the ACP arguments (a script's path, when the program is an interpreter). */
export interface BackendCommand {
  program: string;
  prefixArgs?: readonly string[];
  acpArgs: readonly string[];
}

export interface AcpBackendOptions {
  id: string;
  pluginId: string;
  /** MOSS's own bundled `moss/agent-<id>` entry (what the core grants by id applies). */
  bundled?: boolean;
  /** Its `agentBackends` entry's name, for Settings. */
  name?: string;
  quirks: AgentQuirks;
  clock: Clock;
  /** Overrides the quirks' command (an `agentBackends` entry's `command` and `args`). */
  command?: BackendCommand;
  os?: Os;
  /** Test seam: the system whose levels open it (`fence/open-level.ts`). Default: `os`. */
  opensOn?: () => OpensOn;
  /** Where each session's wire goes, and its stderr: the transcript (transcript.ts). */
  wire?: (sessionId: string) => AgentWire;
  /** The environment the allow-list reads from; the daemon's own by default. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  clientInfo?: { name: string; version: string };
  table?: ProcessTableReader;
  versionTimeoutMs?: number;
  /** Whether macOS still has to ask about a program (the engine's own by default), and how long a start waits for the person's answer. */
  firstOpen?: Pick<FirstOpen, "asks" | "answered">;
  firstOpenWaitMs?: number;
  firstOpenSayMs?: number;
  startTimeoutMs?: number;
  /** How long an agent has to confirm a mode the floor switched it to (the session's `MODE_CONFIRM_MS`). */
  modeConfirmMs?: number;
  /** Which sandboxes hold the fence (S8); the built-in table by default. */
  admissions?: Parameters<typeof admissionFor>[0];
  /** Where a session's sandbox files go: a folder inside the fenced run folder (`<home>/run/agents/<session>`). */
  setupDir?: (sessionId: string) => string;
  /** Places plugins' skills, agent definitions and hooks where this backend reads its own (Claude Code), returning the
   *  `_meta` that points the agent at them. */
  place?: (parts: PluginParts, ctx: { dir: string }) => { meta: Record<string, unknown> };
  /** The record of the user's own selections where the agent saves a session's choice as theirs (review 10); one per
   *  backend instance in memory by default. */
  selections?: UserSelections;
  /** Makes the Windows job object for one agent; lane C's `AgentJob.create` by default. */
  makeJob?: () => AgentJobLike | null;
  /** The agent's read-only mode, for an agent that acts without asking (its quirks file's `readOnlyMode`). */
  readOnlyMode?: { option: string; values: readonly string[] };
  /** Which of its own permission modes fits each level (its quirks file's `levelModes`). */
  levelModes?: LevelModes;
  log?: (line: string) => void;
  /** Where the agent keeps its own model list (its quirks file's `modelList`, a bundled plugin's only). */
  modelList?: ModelListDecl;
  /** Where it keeps its conversations (its quirks file's `savedSessions`, a bundled plugin's only). */
  savedSessions?: SavedSessionsDecl;
  /** The program is an adapter MOSS provides (the quirks file's `launch.adapter`, with its lock read): `adapters` is the
   *  place MOSS keeps them and `runtime` the Bun that runs one (MOSS's own, never the person's `node`). */
  adapter?: AdapterDecl;
  adapters?: AdapterStore;
  runtime?: () => string | Promise<string>;
}

/** What checking the person's programs an adapter drives found: their paths for the adapter's variables, or why not. */
type UsesResult = { ok: true; env: Record<string, string> } | { ok: false; found: boolean; reason: string };

/** `AgentStartSpec`, plus what lane K's own backends read. */
export interface AcpStartSpec extends AgentStartSpec {
  opening?: SavedOpening;
  /** Nobody waits for this start any more: it is given up, however far it is. */
  over?: AbortSignal;
  importHistory?: import("./acp/outside").OutsideHistory;
  background?: import("./background").AgentBackground;
  /** The saved session to go on with (`reattach`) isn't there, so the agent begins anew under its id. */
  begunAnew?: () => void;
  /** Each agent session this start runs on, also those it changes to later (the local model's): they go when the conversation is deleted. */
  began?: (agentSession: string) => void;
  /** The conversation goes on with this saved session from now on (one begun on the local model, once its own model answers). */
  goesOnWith?: (agentSession: string) => void;
  /** The agent session it was copied from, whose prompt cache it asks for (records.ts), for MOSS's coding agent. */
  cacheOf?: string;
  /** The session is a chat (`agents/chat.ts`): what it may reach. */
  chat?: import("./chat").ChatPlaces;
  coordinating?: boolean;
  /** The tools the session is held to (held-tools.ts), for MOSS's coding agent. */
  held?: import("./held-tools").HeldTools;
  /** The plugins' agent definitions, for a backend inside the daemon that can send them off; and the whole names of the bridge tools that have a short one. */
  helpers?: PluginParts["agents"];
  bridgeFull?: Readonly<Record<string, string>>;
  /** Local tool statistics use the same schema the session was offered. */
  bridgeSchemas?: ReadonlyMap<string, unknown>;
  /** The session's memory folder, there and as it really is, for MOSS's coding agent in a session the person opened: the one folder of the
   *  MOSS home it reads and writes. None: the runtime keeps no memory for it. */
  memory?: string;
  /** The agent's finished plan, put to the person (MOSS's own agent hands it over through `ExitPlanMode`); undefined: not here, it is asked about as any call. */
  planAsked?: (callId: string, input: unknown, signal: AbortSignal) => Promise<import("../bots/questions").PlanAnswer | undefined>;
  /** The session runs at read-only: an agent that acts without asking must start in its read-only mode. */
  readOnly?: boolean;
  /** The session's level, for its sandbox writer (which modes it may run in). */
  level?: Level;
  /** The program the manager admitted (and the user OK'd, with its file's hash): `start` refuses another. */
  admitted?: { path: string; version?: string; sha256?: string };
  /** For a backend that runs inside the daemon (`inProcess`): the session's bridge as an in-process MCP server, which it
   *  serves in place of the stdio `bridge` (there is no process to bind a token to). */
  inProcessBridge?: McpSdkServerConfigWithInstance;
  /** The pause this session answers to, for a backend that holds its own tool calls (the in-process ones): the
   *  manager's switch, and for an agent run for another computer, that computer's forwarded switch too (remote.ts). */
  pause?: AgentPauseGate;
  /** A pre-turn folder snapshot still being read. MOSS's own worker waits before any tool runs. */
  readingPoint?: () => Promise<void> | undefined;
  /** What the manager's admission just detected, when nothing waited on the person since: `start` uses it in place of
   *  detecting again (a program probe and a signature check are run once a start, not twice). */
  detected?: AgentDetection;
  /** The start's step timer: each step of `start` that ends is named here (the manager logs the line). */
  mark?: (step: string) => void;
  /** The instruction for an attached session (`bridge/attached.ts`), for a harness whose door is its own session config (Codex's
   *  `developer_instructions`): set by the manager only for such a harness, and only when the group has tools to name. */
  attachedInstruction?: string;
  /** How the session picks its computer, as recorded for it (its meta's `shellMode` and `attachedComputer`), and where an
   *  attach is recorded: for a backend that serves the door to its session (MOSS's coding agent). */
  sessionRouting?: { computer: string; kind: "coding" | "agent"; shellMode?: string; attachedComputer?: string; attachedChanged?(device: string): void; attachedVisited?: readonly string[]; visitedChanged?(visited: readonly string[]): void };
}

/** One session's hooks into the daemon: its transcript (the wire and stderr), and `launched`, called with the agent's
 *  pid right after it starts and before `initialize`, so the bridge's token is bound before the bridge can connect. */
export interface AgentWire {
  tap?: WireTap;
  stderr?: (chunk: Uint8Array) => void;
  /** `contains`: on Windows, the agent's job, which the bridge's caller check reads instead of the process tree. */
  launched?: (pid: number, contains?: (pid: number) => boolean) => void;
  /** The agent's process exited, for whatever reason (its pid). */
  exited?: (pid: number) => void;
  /** Where its sandbox files go: inside the fenced run folder, so no bot or agent can rewrite them. */
  setupDir?: string;
  /** The plugins' skills, agent definitions and hooks in this session's scope. */
  parts?: PluginParts;
}

export function currentOs(): Os {
  return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
}

/** The flags MOSS's Bun runs an adapter with: nothing is fetched at run time (a module the adapter's closure lacks fails
 *  instead of being downloaded), no `.env` of the folder it works in is read, and the run folder's own config is the only
 *  one (a `bunfig.toml` in the person's project configures nothing). */
export const ADAPTER_BUN_FLAGS = (bunfig: string): string[] => ["--no-install", "--no-env-file", `--config=${bunfig}`];

export class AcpAgentBackend implements AgentBackend, AdapterBackend {
  readonly id: string;
  readonly pluginId: string;
  readonly bundled: boolean;
  readonly name: string | undefined;
  readonly quirks: AgentQuirks;
  readonly #opts: AcpBackendOptions;
  /** The requests it made that MOSS doesn't know, each named in the log once. */
  readonly #unknown = new Set<string>();
  readonly #selections: UserSelections;
  /** What happened at the last offer of the adapter's download (`noteAdapter`), for `detect`'s reason. */
  #adapterNote: { declined: true } | { failed: string } | undefined;
  /** The person's programs the adapter drives, as last checked (a check runs a process, and `detect` is called often). */
  #usesSeen = new Map<string, { at: number; result: UsesResult }>();

  constructor(opts: AcpBackendOptions) {
    this.id = opts.id;
    this.pluginId = opts.pluginId;
    this.bundled = opts.bundled === true;
    this.name = opts.name;
    this.quirks = opts.quirks;
    this.#opts = opts;
    this.#selections = opts.selections ?? new UserSelections();
  }

  /** The command for this OS: the override, or the quirks' own. */
  command(): BackendCommand | undefined {
    if (this.#opts.command) return this.#opts.command;
    const argv = this.quirks.launch.command[this.#opts.os ?? currentOs()];
    if (!argv || argv.length === 0) return undefined;
    return { program: argv[0]!, acpArgs: argv.slice(1) };
  }

  /** Where this agent's own model list is declared (`agents/model-list.ts`). */
  get modelList(): ModelListDecl | undefined {
    return this.#opts.modelList;
  }

  /** Its conversations as they lie on this computer, where its plugin says how it keeps them. */
  get saved(): SavedSessions | undefined {
    const decl = this.#opts.savedSessions;
    return decl === undefined ? undefined : new SavedSessions({
      decl, name: this.name ?? this.id, env: () => this.#env(),
      command: async (args, max) => {
        const found = await this.detect();
        if (!found.identityOk || !found.versionOk || !found.path) return undefined;
        return runBounded(found.path, [...(this.command()?.prefixArgs ?? []), ...args], this.#env(), 30_000, max);
      },
    });
  }

  /** The agent's read-only mode (the approval level's option), which MOSS owns. */
  /** Which of its own permission modes fits each level. */
  get levelModes(): LevelModes | undefined {
    return this.#opts.levelModes;
  }

  /** What a start at `level` differs by (`levelStartKey`): a session whose level changed to another key is opened again. */
  startKeyOf(level: Level): string {
    const row = (this.#opts.admissions ?? ADMISSIONS)[this.id]?.[this.#opts.os ?? currentOs()];
    // (Where MOSS draws the agent's sandbox, being without one is said at the start too.)
    return levelStartKey(this.#opts.levelModes, level) + (row?.status === "protected" && opensAt(level, this.#opts.opensOn?.() ?? this.#opts.os) ? " open" : "");
  }

  get readOnlyMode(): { option: string; values: readonly string[] } | undefined {
    const plan = this.#opts.levelModes?.modes?.["read-only"];
    return this.#opts.readOnlyMode ?? (plan === undefined ? undefined : { option: "mode", values: plan });
  }

  /** The backend's own program and identity: a list command of the same program is checked against these. */
  get ownProgram(): { program: string; identity: { versionArgs: readonly string[]; versionPattern: string } } | undefined {
    const c = this.command();
    return c === undefined ? undefined : { program: c.program, identity: this.quirks.launch.identity };
  }

  /** The environment this agent's launch gives a program: the list command runs under the same allow-list. */
  listEnv(): Record<string, string> {
    return this.#env();
  }

  #env(): Record<string, string> {
    return buildAgentEnv(this.quirks.launch.envAllow, this.quirks.launch.envSet, this.#opts.baseEnv);
  }

  async detect(o: { background?: boolean } = {}): Promise<AgentDetection> {
    const a = this.#opts.adapter, background = o.background === true;
    if (a === undefined || this.#opts.adapters === undefined) return this.#detectOwn(background);
    return this.#detectWithAdapter(a, this.#opts.adapters, background);
  }

  get #first(): Pick<FirstOpen, "asks" | "answered"> {
    return this.#opts.firstOpen ?? firstOpen;
  }

  /** The programs whose version ran out of time, in a row, and until when what runs by itself leaves each alone. */
  readonly #late = new Map<string, { n: number; until: number }>();

  /** What a program says of its version. `skipped`: nobody asked for it and macOS would, or it has hung again and again, so it wasn't started. */
  async #version(path: string, args: string[], env: Record<string, string>, background: boolean): Promise<{ out?: string; skipped?: true }> {
    const late = this.#late.get(path), now = this.#opts.clock.now();
    if (background && ((late?.until ?? 0) > now || await this.#first.asks(path))) return { skipped: true };
    try {
      const out = await runCapture(path, args, env, this.#opts.versionTimeoutMs ?? 10_000);
      this.#late.delete(path);
      return { out };
    } catch (err) {
      if (err instanceof TimedOut) {
        const n = (late?.n ?? 0) + 1;
        this.#late.set(path, { n, until: this.#opts.clock.now() + (pauseAfter(n, 60_000) ?? 0) });
      }
      return {};
    }
  }

  async unopened(): Promise<UnopenedProgram[]> {
    const env = this.#env(), pathVar = env["PATH"] ?? env["Path"], cmd = this.command(), a = this.#opts.adapter;
    // (One the person named themselves, in the adapter's variable, is the one it starts.)
    const programs = (a?.uses ?? []).flatMap((u) => (u.identity === undefined ? [] : [{ program: env[u.env] || u.program, args: [...u.identity.versionArgs] }]));
    // Its own command, where that is what starts: not with MOSS's copy of the adapter in place.
    if (cmd !== undefined && (a === undefined || this.#opts.adapters?.status(a).state !== "ready")) programs.push({ program: cmd.program, args: [...(cmd.prefixArgs ?? []), ...this.quirks.launch.identity.versionArgs] });
    const out: UnopenedProgram[] = [];
    for (const { program, args } of programs) {
      const path = await resolveProgram(program, pathVar);
      if (path === undefined || !(await this.#first.asks(path))) continue;
      out.push({
        program: basename(program),
        open: async (signal, waiting) => {
          const quiet = waiting === undefined ? undefined : setTimeout(waiting, this.#opts.firstOpenSayMs ?? FIRST_OPEN_SAY_MS);
          const said = await runCapture(path, args, env, this.#opts.firstOpenWaitMs ?? FIRST_OPEN_WAIT_MS, signal).catch(() => "");
          clearTimeout(quiet);
          // (A no of theirs ends the program without a word.)
          if (said.trim() === "") return !(await this.#first.asks(path));
          await this.#first.answered(path);
          return true;
        },
      });
    }
    return out;
  }

  /** An agent whose adapter MOSS provides. Never fetches and never asks: it says what is there.
   *  1. The person's own program the adapter drives (`claude`, `codex`) must be on this computer, and be that agent's.
   *  2. MOSS's own copy of the adapter, where it was placed, is what runs (the tested one).
   *  3. Else the person's own installed adapter, as before, when the plugin's rules accept it.
   *  4. Else the agent is startable once the adapter is downloaded (installed, not yet usable), and the reason says so. */
  async #detectWithAdapter(a: AdapterDecl, store: AdapterStore, background: boolean): Promise<AgentDetection> {
    const env = this.#env();
    const uses = await this.#usesOf(a, env, background);
    const st = store.status(a);
    if (uses.ok && st.state === "ready") {
      let runtime: string | undefined;
      let why: string | undefined;
      try {
        runtime = await (this.#opts.runtime ?? (() => { throw new Error("MOSS can't run it on this environment yet"); }))();
      } catch (err) {
        why = `MOSS's own runtime can't start it: ${err instanceof Error ? err.message : String(err)}`;
      }
      if (runtime !== undefined) {
        const f = this.#providedFacts(a);
        return {
          installed: true, path: st.entry, version: a.version, sha256: st.digest,
          // The identity is the integrity MOSS verified when it placed the files itself, not a `--version` line.
          identityOk: true, versionOk: f.versionOk, sandboxed: f.sandboxed, reason: f.reason,
        };
      }
      return { installed: true, identityOk: false, versionOk: false, sandboxed: false, reason: why! };
    }
    const own = await this.#detectOwn(background);
    if (own.installed && own.identityOk) return own;
    if (!uses.ok) return { installed: uses.found, identityOk: false, versionOk: false, sandboxed: false, reason: uses.reason };
    const label = this.name ?? this.id;
    const note = this.#adapterNote;
    return {
      installed: true, identityOk: false, versionOk: false, sandboxed: false,
      reason: note === undefined
        ? `${label}'s adapter (${a.package} ${a.version}) isn't on this environment yet: MOSS downloads it the first time you start ${label}, after you say yes`
        : "declined" in note ? adapterDeclinedLine(label) : adapterFailedLine(label, note.failed),
    };
  }

  /** What `detect` says of the provided adapter's version and sandbox: all of it from the declaration and this computer. */
  #providedFacts(a: AdapterDecl): { versionOk: boolean; sandboxed: boolean; reason: string } {
    const sandbox = this.admission(a.version);
    const versionOk = versionSatisfies(a.version, this.quirks.launch.versions);
    return {
      versionOk, sandboxed: sandbox.status === "protected",
      reason: !versionOk ? `version ${a.version} is outside the tested range ${this.quirks.launch.versions}` : sandbox.status === "protected" ? sandbox.evidence : `no sandbox: ${sandbox.reason}`,
    };
  }

  /** The person's programs the adapter drives, found on the agent's PATH and identity-checked; each one's path goes to
   *  the adapter in its environment variable (unless the person set that variable themselves, and the plugin lets it
   *  through). A short memory, since a check runs the program. */
  async #usesOf(a: AdapterDecl, env: Record<string, string>, background = false): Promise<UsesResult> {
    const key = `${env["PATH"] ?? env["Path"] ?? ""}\u0000${JSON.stringify(a.uses ?? [])}`;
    const now = this.#opts.clock.now();
    const seen = this.#usesSeen.get(key);
    if (seen !== undefined && now - seen.at < 10_000) return seen.result;
    const { result, skipped } = await this.#checkUses(a.uses ?? [], env, background);
    // (A look that left a program alone says nothing to a start that comes next.)
    if (!skipped) this.#usesSeen.set(key, { at: now, result });
    return result;
  }

  async #checkUses(uses: readonly AdapterUse[], env: Record<string, string>, background: boolean): Promise<{ result: UsesResult; skipped: boolean }> {
    let skipped = false;
    const done = (result: UsesResult) => ({ result, skipped });
    const set: Record<string, string> = {};
    const label = this.name ?? this.id;
    for (const u of uses) {
      const given = env[u.env];
      if (given !== undefined && given !== "") continue; // the person's own choice, passed through
      const path = await resolveProgram(u.program, env["PATH"] ?? env["Path"]);
      if (!path) return done({ ok: false, found: false, reason: `${u.program} isn't installed on this environment, and ${label}'s adapter drives it` });
      if (u.identity !== undefined) {
        const { out, skipped: left } = await this.#version(path, [...u.identity.versionArgs], env, background);
        if (left === true) skipped = true;
        else if (out === undefined || !new RegExp(u.identity.versionPattern, "m").test(out.trim())) {
          return done({ ok: false, found: true, reason: `${path} doesn't answer ${u.identity.versionArgs.join(" ")} as ${u.program} does` });
        }
      }
      // The adapter spawns this itself on MOSS's Bun, which refuses an npm `.cmd` shim: hand it what the shim runs.
      const start = await startablePath(u.program, u.env, path);
      if (!start.ok) return done({ ok: false, found: true, reason: start.reason });
      set[u.env] = start.path;
    }
    return done({ ok: true, env: set });
  }

  async adapterOffer(): Promise<AdapterOffer | undefined> {
    const a = this.#opts.adapter;
    const store = this.#opts.adapters;
    if (a === undefined || store === undefined) return undefined;
    // A copy that is there and whole needs nothing; one that was changed is fetched afresh (behind the card again).
    const there = store.verify(a);
    if (there.ok) return undefined;
    const uses = await this.#usesOf(a, this.#env());
    // An agent whose own program isn't here gets no download: `detect` says what is missing.
    if (!uses.ok) return undefined;
    // The person said no and their own adapter works: they are not asked again until MOSS restarts.
    if (this.#adapterNote !== undefined && "declined" in this.#adapterNote) {
      const own = await this.#detectOwn();
      if (own.installed && own.identityOk) return undefined;
    }
    const st = store.status(a);
    return store.offerOf(a, st.state === "changed" ? `the copy MOSS kept ${st.why}` : undefined);
  }

  /** What the start will be once the adapter is placed: the same version, sandbox and run file `detect` will then say. */
  async adapterStart(): Promise<AdapterStartFacts | undefined> {
    const a = this.#opts.adapter;
    const store = this.#opts.adapters;
    if (a === undefined || store === undefined) return undefined;
    try {
      await (this.#opts.runtime ?? (() => { throw new Error("MOSS can't run it on this environment yet"); }))();
    } catch {
      return undefined; // `detect` says why it can't start
    }
    const f = this.#providedFacts(a);
    return { path: store.entryOf(a), version: a.version, versionOk: f.versionOk, sandboxed: f.sandboxed, pin: adapterPin(a) };
  }

  async provideAdapter(): Promise<AdapterPlaced> {
    const a = this.#opts.adapter;
    const store = this.#opts.adapters;
    if (a === undefined || store === undefined) throw new ContractError("not_installed", `${this.id} has no adapter for MOSS to provide`);
    const ready = await store.ensure(a);
    this.#usesSeen.clear();
    // The whole copy, checked now: what a yes for the start is bound to is exactly this one.
    const whole = store.verify(a);
    if (!whole.ok) throw new ContractError("failed", `${a.package} ${a.version} was placed but ${whole.why}, so it won't be run`);
    if (whole.digest !== ready.digest) throw new ContractError("failed", `${a.package} ${a.version}'s copy isn't the one that was placed, so it won't be run`);
    return { path: ready.entry, version: a.version, digest: whole.digest };
  }

  noteAdapter(outcome: { declined: true } | { failed: string } | { ok: true }): void {
    this.#adapterNote = "ok" in outcome ? undefined : outcome;
  }

  async #detectOwn(background = false): Promise<AgentDetection> {
    const cmd = this.command();
    const none = { installed: false, identityOk: false, versionOk: false, sandboxed: false };
    if (!cmd) return { ...none, reason: `${this.id} has no command for this OS` };
    const env = this.#env();
    const path = await resolveProgram(cmd.program, env["PATH"] ?? env["Path"]);
    if (!path) return { ...none, reason: `${cmd.program} isn't installed on this environment` };
    const id = this.quirks.launch.identity;
    const { out, skipped } = await this.#version(path, [...(cmd.prefixArgs ?? []), ...id.versionArgs], env, background);
    if (skipped === true) return { installed: true, path, identityOk: true, versionOk: false, sandboxed: this.admission(undefined).status === "protected", reason: `${path} wasn't started only to look at it` };
    const m = out === undefined ? null : new RegExp(id.versionPattern, "m").exec(out.trim());
    const version = m ? (m[1] ?? m[0]).trim() : undefined;
    let identityOk = m !== null;
    let reason: string | undefined = identityOk ? undefined : `${path} doesn't answer ${id.versionArgs.join(" ")} as ${this.id} does`;
    if (identityOk && id.signer && (this.#opts.os ?? currentOs()) === "macos") {
      if (!(await signedByTeam(path, id.signer))) {
        identityOk = false;
        reason = `${path} isn't signed by ${this.id}'s publisher, or its signature doesn't verify`;
      }
    }
    const versionOk = version !== undefined && versionSatisfies(version, this.quirks.launch.versions);
    const sandbox = this.admission(version);
    return {
      installed: true, path, ...(version === undefined ? {} : { version }), identityOk, versionOk,
      sandboxed: sandbox.status === "protected",
      reason: reason ?? (!versionOk ? `version ${version ?? "unknown"} is outside the tested range ${this.quirks.launch.versions}` : sandbox.status === "protected" ? sandbox.evidence : `no sandbox: ${sandbox.reason}`),
    };
  }

  /** This backend's sandbox on this OS at this version (S8). */
  admission(version: string | undefined): SandboxAdmission {
    return admissionFor(this.#opts.admissions ?? ADMISSIONS, this.id, this.#opts.os ?? currentOs(), version);
  }

  /** The plugins' parts placed again for a running session (a plugin turned on, off, removed or updated): the
   *  session's own placed folder is written afresh, so what was turned off or removed is gone from it. Only a backend
   *  that reads its own folders places anything. */
  placeAgain(_sessionId: string, parts: PluginParts, dir: string): void {
    if (!this.#opts.place) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#opts.place(parts, { dir });
  }

  async listExternal(spec: Pick<AcpStartSpec, "sessionId" | "root" | "fence" | "admitted" | "detected" | "level">, setupDir: string) {
    const listing: import("./acp/outside").OutsideSession[] = [];
    const process = await this.#launch({ ...spec, listing, setupDir });
    await process.stop();
    return listing;
  }

  async checkImported(spec: Pick<AcpStartSpec, "sessionId" | "root" | "fence" | "admitted" | "detected" | "level">, setupDir: string, load: string) {
    const process = await this.#launch({ ...spec, listing: { load }, setupDir });
    await process.stop();
  }

  async start(spec: AcpStartSpec): Promise<AcpAgentSession> {
    return this.#launch(spec);
  }

  async #launch(spec: Omit<AcpStartSpec, "bridge"> & ({ bridge: BridgeServer; listing?: never } |
    { listing: import("./acp/outside").OutsideSession[] | { load: string }; setupDir: string; bridge?: never })): Promise<AcpAgentSession> {
    const mark = spec.mark ?? (() => {});
    const d = spec.detected ?? await this.detect();
    mark("backend.detect");
    if (!d.installed || !d.path) throw new ContractError("not_installed", d.reason ?? `${this.id} isn't installed on this environment`);
    if (!d.identityOk) throw new ContractError("refused", d.reason ?? `${d.path} isn't ${this.id}'s program`);
    // An adapter MOSS provides: the whole copy is checked against what MOSS placed, now, before it runs.
    const adapter = this.#opts.adapter;
    const provided = adapter !== undefined && this.#opts.adapters !== undefined && d.path === this.#opts.adapters.entryOf(adapter);
    let digest = d.sha256;
    if (provided) {
      const v = this.#opts.adapters!.verify(adapter!);
      if (!v.ok) throw new ContractError("refused", `${this.id} wasn't started: its adapter changed after MOSS placed it (${v.why}), so it won't be run`);
      digest = v.digest;
      mark("backend.verify");
    }
    // The program MOSS admitted, not another one that took its place since (K-M2 review 5).
    if (spec.admitted) {
      const a = spec.admitted;
      if (d.path !== a.path || d.version !== a.version || (a.sha256 !== undefined && (digest ?? await programHash(d.path)) !== a.sha256)) {
        throw new ContractError("refused", `${this.id} wasn't started: its program changed after it was checked`);
      }
      mark("backend.program-check");
    }
    if (!this.quirks.mcp.transports.includes("stdio")) throw new ContractError("refused", `${this.id} takes no stdio MCP server, so the bridge can't reach it`);
    const readOnly = spec.readOnly === true && this.quirks.marks.includes("unasked-actions");
    const readOnlyMode = this.readOnlyMode;
    if (readOnly && !readOnlyMode) throw new ContractError("refused", `${this.id} acts without asking and has no read-only mode, so it can't start at read-only`);
    const cmd = this.command()!;
    const wire: AgentWire = spec.listing ? { setupDir: spec.setupDir } : this.#opts.wire?.(spec.sessionId) ?? {};
    // The fenced set, in the backend's own format, where its sandbox is admitted: none where the level opens this environment.
    const sandbox = this.admission(d.version);
    let setup: ReturnType<Extract<SandboxAdmission, { status: "protected" }>["writer"]> = {};
    if (sandbox.status === "protected" && !opensAt(spec.level, this.#opts.opensOn?.() ?? this.#opts.os)) {
      const dir = wire.setupDir ?? this.#opts.setupDir?.(spec.sessionId);
      if (!dir) throw new ContractError("refused", `${this.id}'s sandbox needs a setup folder`);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      setup = sandbox.writer(spec.fence, { root: spec.root, dir, home: homedir(), env: this.#env(), ...(spec.level ? { level: spec.level } : {}) });
      for (const f of setup.files ?? []) writeFileSync(join(dir, f.name), f.content, { mode: 0o600 });
    }
    mark("backend.sandbox-setup");
    // The plugins' skills, agents and hooks, where this backend reads its own.
    const parts = wire.parts;
    let placedMeta: Record<string, unknown> | undefined;
    if (this.#opts.place && parts && (parts.skills.length + parts.agents.length + parts.hooks.length) > 0) {
      const dir = wire.setupDir ?? this.#opts.setupDir?.(spec.sessionId);
      if (dir) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        placedMeta = this.#opts.place(parts, { dir }).meta;
      }
    }
    // Codex's adapter starts MCP servers beside the session and doesn't wait for them unless asked: asked, the first request of the first
    // turn already carries our group (measured: codex-acp 2.6.0, `_meta.mcpStartupAwaitTimeoutMs`).
    const startupMeta = this.id === "codex" ? { mcpStartupAwaitTimeoutMs: 30_000 } : undefined;
    const meta = setup.meta || placedMeta || startupMeta ? mergeObjects(mergeObjects(startupMeta ?? {}, setup.meta ?? {}), placedMeta ?? {}) : undefined;
    // Windows: every agent runs in its own job object (lane C's), or not at all.
    let job: AgentJobLike | undefined;
    if ((this.#opts.os ?? currentOs()) === "windows") {
      job = (this.#opts.makeJob ?? (() => AgentJob.create()))() ?? undefined;
      if (!job) throw new ContractError("refused", `${this.id} wasn't started: Windows wouldn't make a job object to hold it`);
    }
    // MOSS's own Bun runs the adapter's run file, with the person's own program handed in its variable.
    let command = d.path;
    let prefix: readonly string[] = cmd.prefixArgs ?? [];
    let usesEnv: Record<string, string> = {};
    if (provided) {
      try {
        command = await (this.#opts.runtime ?? (() => { throw new Error("MOSS can't run it on this environment yet"); }))();
      } catch (err) {
        throw new ContractError("refused", `${this.id} wasn't started: MOSS's own runtime can't start its adapter (${err instanceof Error ? err.message : String(err)})`);
      }
      prefix = [...ADAPTER_BUN_FLAGS(this.#opts.adapters!.bunfig()), d.path];
      const uses = await this.#usesOf(adapter!, this.#env());
      if (!uses.ok) throw new ContractError("not_installed", `${this.id} wasn't started: ${uses.reason}`);
      usesEnv = uses.env;
    }
    mark("backend.place+uses");
    if (spec.over?.aborted === true) throw new ContractError("closed", `${this.id}'s start was given up`);
    // What only its start can say of the level (a flag, a variable): MOSS's own table, for this process alone.
    const atLevel = spec.listing || spec.level === undefined ? undefined : this.#opts.levelModes?.start?.[spec.level];
    const proc = await startContained({
      command,
      args: [...prefix, ...(atLevel?.args ?? cmd.acpArgs), ...(setup.args ?? [])],
      cwd: spec.root,
      env: { ...this.#env(), ...(atLevel?.env ?? {}), ...usesEnv, ...(spec.listing ? setup.env : harnessSessionEnv(this.id, setup.env ?? {}, this.#env(), { server: spec.bridge.name, bridge: spec.bridge, ...(spec.attachedInstruction === undefined ? {} : { instruction: spec.attachedInstruction }) })) },
      ...(wire.stderr ? { onStderr: wire.stderr } : {}),
    }, { ...(this.#opts.table ? { table: this.#opts.table } : {}), ...(job ? { job } : {}) });
    if (!proc.contained) throw new ContractError("refused", `${this.id} wasn't started: it couldn't be put in its job object`);
    if (proc.pid) wire.launched?.(proc.pid, proc.contains);
    void proc.exited.then(() => wire.exited?.(proc.pid));
    mark("backend.spawn");
    return AcpAgentSession.open({
      ...(spec.mark ? { mark: spec.mark } : {}),
      ...(spec.over ? { over: spec.over } : {}),
      quirks: this.quirks,
      clock: this.#opts.clock,
      process: proc,
      cwd: spec.root,
      ...(spec.folders === undefined ? {} : { folders: spec.folders }),
      // Codex takes our server from its config alone (`CODEX_CONFIG`, above): a server handed in at `session/new` cannot carry `omit_tools_from`,
      // and one of the same name there takes the config's entry's place, which leaves our tools deferred behind `tool_search` (measured:
      // codex-measure's every working row hands it in the config only, and the proof's first Codex run saw no tool of ours declared).
      mcpServers: spec.listing || this.id === "codex" ? [] : [stdioServerOf(spec.bridge)],
      ...(spec.listing ? { listing: spec.listing } : {}),
      ...(spec.importHistory ? { importHistory: spec.importHistory } : {}),
      ...(spec.instructions === undefined ? {} : { instructions: spec.instructions }),
      ...(meta ? { meta } : {}),
      ...(spec.reattach === undefined ? {} : { reattach: spec.reattach }),
      ...(spec.fork === undefined ? {} : { fork: spec.fork }),
      ...(spec.model === undefined ? {} : { model: spec.model }),
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      ...(wire.tap ? { tap: wire.tap } : {}),
      ...(this.#opts.clientInfo ? { clientInfo: this.#opts.clientInfo } : {}),
      selections: { keeper: this.#selections, backend: this.id },
      ...(readOnlyMode ? { readOnlyMode } : {}),
      ...(readOnly ? { readOnly: true } : {}),
      ...(setup.modeFloor ? { modeFloor: setup.modeFloor } : {}),
      ...(this.#opts.levelModes && !spec.listing ? { levelModes: this.#opts.levelModes } : {}),
      ...(spec.level ? { level: spec.level } : {}),
      unknownRequest: (method) => {
        if (this.#unknown.has(method) || this.#unknown.size >= 64) return;
        this.#unknown.add(method);
        this.#opts.log?.(`[agents] ${this.id} asked for ${JSON.stringify(method.slice(0, 128))}, which MOSS doesn't know: it was told that it isn't supported`);
      },
      ...(this.#opts.modeConfirmMs === undefined ? {} : { modeConfirmMs: this.#opts.modeConfirmMs }),
      ...(this.#opts.startTimeoutMs === undefined ? {} : { startTimeoutMs: this.#opts.startTimeoutMs }),
    });
  }
}

/** The environment a harness's session adds for our group, over what the sandbox writer already set (`setup`). Session settings
 *  only, handed in the process's own environment: nothing is written to the person's files. Codex: its `CODEX_CONFIG` carries our
 *  server's preload and approval settings and the instruction (`bridge/attached.ts`), merged with the writer's profile. Any
 *  other harness: what the writer set. */
export function harnessSessionEnv(backend: string, setup: Record<string, string>, base: Record<string, string>, group: { server: string; instruction?: string; bridge?: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> } }): Record<string, string> {
  if (backend !== "codex") return setup;
  return { ...setup, CODEX_CONFIG: mergeCodexConfig(setup["CODEX_CONFIG"] ?? base["CODEX_CONFIG"], codexGroupConfig(group)) };
}

function mergeObjects(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] = v && cur && typeof v === "object" && typeof cur === "object" && !Array.isArray(v) && !Array.isArray(cur) ? mergeObjects(cur as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return out;
}

/** The bridge as `session/new` takes it: its token only in `env` (S5 edit 4). */
export function stdioServerOf(b: BridgeServer): StdioMcpServer {
  return { name: b.name, command: b.command, args: [...b.args], env: Object.entries(b.env).map(([name, value]) => ({ name, value })) };
}

/** A program's real path: as given when it has a separator, else the first match on PATH. */
export async function resolveProgram(program: string, pathVar: string | undefined): Promise<string | undefined> {
  const found = /[\\/]/.test(program) ? program : await findOnPath(program, pathVar, { windows: process.platform === "win32", extensions: [".exe", ".cmd", ".bat"] });
  return found === undefined ? undefined : realpath(found).catch(() => undefined);
}

/** A program that gave no answer in its time. */
export class TimedOut extends Error {
  constructor() { super("timed out"); }
}

/** Runs `cmd` and gives its stdout (64 KiB at most): an agent's version probe. Exported for the spawn-note test. `signal`: nobody waits any more. */
export async function runCapture(cmd: string, args: string[], env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  const [program, ...before] = await programStart(cmd, env);
  const plan = spawnPlan(program, [...before, ...args]);
  return new Promise((resolve, reject) => {
    const child = spawn(plan.file, plan.args, { env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, windowsVerbatimArguments: plan.verbatim });
    noteSpawned(child.pid, child); // C-M1: an agent's version probe is never the user
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      if (out.length < 64 * 1024) out += c;
    });
    const over = (): void => {
      child.kill("SIGKILL");
      reject(new TimedOut());
    };
    const timer = setTimeout(over, timeoutMs);
    const settled = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", over);
    };
    if (signal?.aborted === true) over();
    else signal?.addEventListener("abort", over, { once: true });
    child.on("error", (e) => {
      settled();
      reject(e);
    });
    afterLastWords(child, "an agent's version", () => {
      settled();
      resolve(out);
    });
  });
}

/** macOS: whether the signature verifies (`--strict`) and its leaf certificate is the team's, an Apple-issued one. */
async function signedByTeam(path: string, team: string): Promise<boolean> {
  if (!/^[A-Z0-9]{10}$/.test(team)) return false;
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
  return new Promise<boolean>((resolve) => {
    const c = spawn("/usr/bin/codesign", ["--verify", "--strict", "-R", requirement, path], { stdio: "ignore", windowsHide: true });
    c.on("close", (code) => resolve(code === 0));
    c.on("error", () => resolve(false));
  });
}
