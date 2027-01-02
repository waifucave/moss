import { SDK_VERSION } from "@waifucave/clover-agent-sdk";

/** The test-build define (scripts/build-daemon.ts): `false` in a release build, a label in a test build, undeclared from source. */
declare const __MOSS_TEST_BUILD__: boolean | string | undefined;

/** The exact peer versions this daemon was written against (P8b-3). The ^ ranges in package.json
 *  are what INSTALLS; these are what the tests PROVE installed. Bump together with the pins. */
/** Bumped to 0.0.135 (2026-12-23; 0.0.133 and 0.0.134 were not taken here): what a session's context holds (`Query.contextUsage`, `compactionRoom`), `compact()` that says
 *  when there is nothing to compact, and a live spoken conversation (`openConversation`, the list `CONVERSATION_MODELS`), which nothing here uses yet. */
/** Bumped to 0.0.137 (2026-12-23; 0.0.136 was not taken here): the model is told what an MCP server the engine connects to says about using it, as that server's own words
 *  (`mcpServerInstructions: false` leaves it out; a plugin's server runs in MOSS, which tells its text itself), and Google's Gemini Live 1 as a conversation. */
/** Bumped to 0.0.175 (2027-01-02): a date or plan note, or a tool change, before a reply without a word no longer stops a conversation. With 0.0.174: Claude on Bedrock and OpenRouter keeps the cached beginning when tools, effort or instructions change; the organisation's name. With 0.0.173: tools, effort and instructions change without losing the cached beginning; families for the other kinds of models. With 0.0.172: a frame says when the provider has the session's request. With 0.0.171: a short temp folder for a session's commands, so programs that keep a socket there start. With 0.0.170: what a provider says a request cost counts as its cost, summaries and reviews counted. With 0.0.169: what OpenAI's pictures cost before they are made, no cost of a talk before its first count, Google's thoughts counted apart. With 0.0.168: live conversations and decision models of more makers, WebSocket connections that last from step to step, what speech costs, pictures as a plugin's handlers (0.0.167 was not taken here). With 0.0.166: local models keep the whole conversation, more makers and hosts, announced prices, scripts on other computers. With 0.0.165: cut streams and silent ends are told apart, Stop ends a stalled stream at once, Read on large files, the Asian makers' thinking switches and refusals. With 0.0.164: a turn whose reader leaves ends its retries on the OpenAI adapters too. With 0.0.163: a provider that stalls, refuses or answers in pieces is always reported, and the file, search and command tools keep files whole. With 0.0.162: Claude on Google Cloud; no waiting on a dead connection after a change of network. With 0.0.161: every provider's conversations hold, and a refused one is repaired. With 0.0.160: a failed tool result with a picture no longer stops a conversation. With 0.0.159: a compaction keeps whole tool rounds, tool answers say how much was shown. With 0.0.157: the models on Amazon Bedrock have prices. With 0.0.156: a background command has no time limit unless it is given one, and then two hours at most. With 0.0.155: how long each model's prompt cache lives, a longer life for a conversation that pauses, Claude on Bedrock cached, and one cache for a copied conversation; what is written to a cache is counted at its own price. With 0.0.153: a copy of the agent that knows the whole conversation shares its parent's cache, and an ordinary agent can still be waited for. With 0.0.152: a command with no sandbox can have its host's launcher in front of it (another computer's live folder). With 0.0.151: a session's first message never waits for ever on a git question. With 0.0.150: a video's captions in the language spoken, and the person's sign-in once after a refusal. With 0.0.149: a session's thread loads one model catalog, and a refused call counts as failed. With 0.0.148: on Windows an agent keeps notes in its project's memory folder, and the protected folders are recognised. With 0.0.147: on Linux a command leaves none of the folders its sandbox mounts on in the project; on Windows a session's own engine is no
 *  longer taken for another process; its tools are loaded once; git's answers come by a file. With 0.0.145: the host has a word before each agent of a workflow and says how many work at once (`workflowAgents`,
 *  `agents/many-agents.ts`). With 0.0.144: a request that has to be sent again is told when it happens. With 0.0.143: a sign-in to an MCP server that takes only `localhost` comes back there (`oauth.callbackHost`), and an app that registers itself is
 *  named MOSS. With 0.0.142: MOSS names the git the runtime runs for its own questions (`gitProgram`, `platform/git-program.ts`). With 0.0.141: on Linux, a project stays writable when a protected file is missing in a folder above it. With 0.0.140: on Linux,
 *  a project inside a folder too full to look through keeps its shell. With 0.0.139: a session whose
 *  writer was stopped opens again whoever has its process number now, a runtime that ends before its first word says why
 *  (`CLIConnectionError.reason`), and a deleted session leaves nothing behind. With 0.0.138: a live spoken conversation as the handlers a
 *  plugin exports, and more voices. */
export const REQUIRED_WINTER_AGENT_SDK = "0.0.175";
/** The first agent runtime whose Linux sandbox CAN run a session's commands in one network namespace the host holds (`launcher.networkNamespace: "joined"`,
 *  0.0.104). The real-sandbox rows that drive the feature need only this: they build the session's namespace themselves, so they run on the pin. */
export const NETWORK_NAMESPACE_RUNTIME_MIN = "0.0.104";
/** The first agent runtime from which local ports are ON in production. A command in a joined run is bubblewrap's child inside the holder's user namespace, where
 *  the caller is uid 0: on 0.0.104 it would see itself as uid 0 (no capabilities, but `tar`, `cp -a`, Postgres and package managers behave differently as root). The
 *  person's own user and group ids with and without local ports is the rule; the runtime tells bubblewrap the ids to show in a joined run from 0.0.105. Until then
 *  each command keeps a network namespace of its own, as before. */
export const LOCAL_PORTS_RUNTIME_MIN = "0.0.105";
/** The first agent runtime that takes the shell its command hooks run in (`hookShellPath`): before it the invoker starts `/bin/sh`, which a Windows computer doesn't have, so a
 *  hook in a coding session's settings cannot start there. MOSS names Git for Windows' bash (`runtime-sdk/hook-shell.ts`) from this runtime on. */
export const HOOK_SHELL_RUNTIME_MIN = "0.0.105";
/** The first agent runtime with which a coding session may send off a copy of itself that knows the whole conversation (`Options.forkSubagent`). With the ones before it
 *  the option took the choice to wait for an ordinary agent from the model, and nothing it read said that a copy costs more. */
export const FORK_AGENTS_RUNTIME_MIN = "0.0.153";
/** The first agent runtime whose script manual names only the runtime's own tools; what a script can do on other environments is then MOSS's note alone
 *  (`script-words.ts`), which until then also takes back what the manual says of a `computer` field and two tools MOSS doesn't have. */
export const SCRIPT_MANUAL_RUNTIME_MIN = "0.0.166";
/** Whether local ports are ON for this host and agent runtime (`LOCAL_PORTS_RUNTIME_MIN`, Linux only): the ONE decision the daemon makes (`sessionNetworksFor`). */
export function localPortsGate(os: string, runtimeVersion: string): boolean {
  return os === "linux" && runtimeAtLeast(runtimeVersion, LOCAL_PORTS_RUNTIME_MIN);
}

let runtimeVersionSeam: string | undefined;
/** TEST ONLY: the agent runtime version the gate reads (undefined: the linked runtime's own). A release build has no such door: it throws there (the same guard as the driver's
 *  `treeHooksForTest`, `__MOSS_TEST_BUILD__` defined false by `scripts/build-daemon.ts`). */
export function setRuntimeVersionForTestsOnly(version: string | undefined): void {
  if (typeof __MOSS_TEST_BUILD__ !== "undefined" && __MOSS_TEST_BUILD__ === false) throw new Error("setRuntimeVersionForTestsOnly isn't in a release build");
  runtimeVersionSeam = version;
}
/** The agent runtime version the local-ports gate reads: the test seam, or the linked runtime's. */
export function runtimeVersionForGate(linked: string): string { return runtimeVersionSeam ?? linked; }
/** Whether `version` (`x.y.z`) is `min` or later; an unreadable version is not. */
export function runtimeAtLeast(version: string, min: string): boolean {
  const parse = (v: string): number[] | undefined => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v); return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])]; };
  const a = parse(version), b = parse(min);
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  return true;
}
/**
 * THE CODING AGENT BINARY, on its own pin since A-M1. Code sessions run embedded and no session spawns
 * it any more; it is lane K's (the coding agent that becomes an ACP agent, spec §9.3), and the tests that
 * measure the binary itself run it. It stays the last published build of
 * `winter-agent-sdk-darwin-arm64`, at this version (core's own optional dependency), until K
 * builds its own.
 */
export const CODING_AGENT_BINARY_VERSION = "0.0.55";
/** Bumped to 0.0.132 (2026-12-23; 0.0.131 was not taken here): a text is said while it is still being written (`openSpeech`, `speechVoices`, `speechSpeakerHandlers`, the
 *  list `VOICE_MODELS` with prices and the days they change), over Fish Audio, xAI, Google and ElevenLabs, whose key goes in `xi-api-key`; the keyed socket carries
 *  bytes where asked for, which `net.socket` stands on (its host half is `HostKeyedSocket`); the SDK is built with Bun 1.4.4 as MOSS is. */
/** Bumped to 0.0.130 (2026-12-23): an answer that is being written says how many tokens it has so far (`message_delta` carries `usage.output_tokens`), and xAI is
 *  called at the address its own documents give. */
/** Bumped to 0.0.129 (2026-12-23; 0.0.128 was never published): a tool that was withdrawn in a conversation and is loaded again is offered to Claude again; an ended
 *  model's row names the one that takes its place and an announced end its day (`successorOf`, `modelEnded`); what the sandbox stopped is reported as data; speech to
 *  text for a recording and live sound; the local engine says `stopping` until its process has ended; on Linux a start the sandbox lost is always made again. */
/** Bumped to 0.0.127 (2026-12-23): a resumed session has its task list again (rebuilt from its transcript, over a compaction, with its subagents' tasks), and on Linux
 *  a command starts even while settings are saved. */
/** Bumped to 0.0.126 (2026-12-23): the models of the last weeks (Claude Opus and Sonnet 5.6, GPT-6.3 Astra, Gemini Helium, GLM-5.4, MiniMax M4 and others), 148 rows marked
 *  deprecated; `opus`, `sonnet`, `astra` and GLM `strong` name the new models, Muse `contributor` is `ember`, MiniMax `m2.7` is `flash`. No new API.
 *  Before that, 0.0.125 (2026-12-22): a stop of the local engine that comes while another is under way is over when the engine has ended, as the first is.
 *  Before that, 0.0.124 (2026-12-22): the runtime runs a language model itself. The provider runtime carries a local engine (llama.cpp's server, pinned by address and
 *  SHA-256, for the model its host hands over: `createLocalEngine`, `openLocalEngineDoor`, `stageLocalEngine`, `localModelCatalog`; the runtime names no model of its
 *  own), which keeps what it has read of a chat when the engine is let go; the catalog has the provider `local`, with no row; and a host may word the runtime's tools
 *  in its own few words (`Options.toolDescriptions`). Before that, 0.0.123 (2026-12-20) for public X picture addresses, WeChat Channels post documents and selection among offered video heights and frame rates.
 *  Before that, 0.0.122 (2026-12-19): the web package's third entry `@waifucave/clover-web/signin` — the person's own sign-in for a site, moved from MOSS's sign-in plugin (`readSiteCookies` and `openSiteSignIn` through the host's yt-dlp runner, `signInSeam`, `WeChatSession`, `tempFiles`/`sweepJars`, the browser lookups; cookies only after a refusal, one site only, Safari never read, the jar removed, nothing read without the host's announcement first); and in the media entry, `SignInSeam.cookies(url, what?)` naming video, post or page in the first line, `SignInSeam.cookieFetch` and `PostCtx.signIn` (a post reader retries once with the person's cookies after a refusal; Reddit uses it: the post, its body, pictures and first 100 comments), and `SessionSource.fetch`/`readsBrowser` for WeChat. MOSS's sign-in plugin is now a thin wrapper over the entry (its point, its runner, yt-dlp's staged path, its words and its announcement line), and the web plugin hands the media entry the seam with `what` and a guarded cookie fetch over its declared-host fetch. Before that, 0.0.121 (2026-12-19): the web package's second entry `@waifucave/clover-web/media` — WebFetch's media half, moved unchanged from MOSS's web plugin (an image, video, audio or HLS address saved to a file; a page's declared media found and saved; a video site's video through the host's yt-dlp, WeChat Channels through its own resolver, a direct video link as a background download job), plus its documents: one address as one whole markdown document with facts (`pageDocument`, `readPost` for X, Reddit and Bluesky posts and `isWeChatArticle` for WeChat articles, `videoDocument` and `viaYtDlp`'s `document` option: description, a captions transcript, the first 100 comments with one level of replies), `settingsNotApplied` on the one-file paths, and `buildWebFetchMultiDigestRequest` (one question over several documents); `ExaSearchResultItem.image` (the image Exa associates with a result, when it is an https address; nothing is fetched for it). The package carries no program: the host passes yt-dlp, deno and ffmpeg paths, the fetch, the temp folder, the blocked list, the size caps, the sign-in seam and its words; the moved engine's MIT notice travels in the package's `NOTICE`. MOSS's web plugin now imports the media half from the package and keeps only its side (the programs' staged paths, its settings, the sign-in point, its words). Before that, 0.0.120 (2026-12-19): a host's in-process tool server can give a per-call concurrency answer (`McpSdkServerConfig.concurrentCalls`, beside `concurrentTools` and `toolLanes`): a synchronous pure function of one call's input, keyed by the server's own tool name, asked after `readOnlyHint` and a tool's lane and before the blanket declaration; exactly `true` runs that call beside the round's other calls, `false`, any other answer or a throw is serial (the throw swallowed there); a scheduling statement only, never a read-only marking anywhere else, and the functions do not cross the config JSON to a spawned runtime, which schedules such calls serially. MOSS declares it for `run_tool` (`tree/run-tool.ts`). Before that, 0.0.119 (2026-12-18): a folder's path keys (`compatibilityKeys`: the transcript, memory and temp keys) are read from git's own files, never by starting `git`, with the same strings as before and a 5 s memo per folder; `gitDiscover(cwd)` exported (the git dir, the common dir and the checkout's top folder, from the same walk). Before that, 0.0.118 (2026-12-18): the default mode's top level in Codex's names and groups, only when the host offers `exec` (MOSS sets no `execTool`, so its sessions keep today's tools); the shell-task kit for hosts (`createShellTasks`: the runtime's Bash run, background tasks and `write_stdin` on its one process table, a remote run fed through `remote()`), which `exec-tools/table.ts` keeps every command of the exec tools in. Before that, 0.0.117 (2026-12-15): all opt-in and none changes a session on its own: the `exec` script tool (off unless `execTool`), `apply_patch` and its exports (`applyPatchOps`, `applyHunks`), a Bash `workdir` for nested callers, `write_stdin` for a background Bash, and `runCommand`'s `stdin` pipe (`onSpawned`'s `writeStdin` and `closeStdin`). Before that, 0.0.116 (2026-12-13): a Bash or PowerShell call's live working folder reaches the host (`canUseTool` options `cwd`, PreToolUse input `tool_cwd`, both optional
 *  and ignored by older hosts; MOSS reads neither yet); a command that can change the folder (`cd`, `pushd`, `popd`) runs alone in its round. Before that, 0.0.115 (2026-12-13): a Bash command that exits nonzero, or dies by a signal, is a tool error (`isError: true`, `[exit N]` still in its text) and
 *  reaches the hooks as a failure, which may replace its text (`updatedToolOutput`); an interrupt ends the turn's provider request at once, on every transport;
 *  the read side of a command's macOS profile draws fewer path filters. Before that, 0.0.114 (2026-12-12): a session lease whose process is gone is taken over on macOS and Windows even when its pid was reused (the
 *  lease records the process's start time); a sandboxed command's Seatbelt profile drops path filters that decide nothing, so it applies faster
 *  with the same verdicts. Before that, 0.0.113 (2026-12-11): a command run under the macOS process holder reports its own exit code; a model plugin may be handed a keyed
 *  WebSocket (`AdapterContext.socket`, optional; MOSS's plugin host offers no `net.socket`, so adapters stay on HTTP); Codex and Azure rows carry
 *  the optional catalog fields `websocket` and `continuity`. Before that, 0.0.112 (2026-12-11): a sandboxed command starts at any deny-list size (macOS: the Seatbelt profile goes to `sandbox-exec` as a
 *  file in a checked folder under `/private/tmp`; Linux: bubblewrap's argument limit), and the roots left out so it fits are named
 *  `too-many-mounts` ("too many protected paths for one command's sandbox" in Bash's note; `writeRootsLeftOut` here reads it); the plan is
 *  drawn faster; `Query.runCommand` lets a host start an approved Bash or PowerShell command as a background task (not used by MOSS yet).
 *  0.0.111 and 0.0.112 change no provider catalog row. */
/** Earlier: bumped to 0.0.110 (2026-12-10): on a provider's own catalog endpoint, openai and xai keep one Responses WebSocket per conversation and
 *  send only what is new (storing stays off; any miss falls back to the full request or plain HTTP), anthropic and console use Anthropic's
 *  message threads (a user's own base URL stays plain); fewer transcript fsyncs; a host's hook callbacks of one event travel in one round
 *  trip (`hook_batch`, negotiated by the SDK); the catalog rows carry `websocket` and `continuity`. */
/** Earlier: bumped to 0.0.108 (2026-12-10): a model's faster modes (Anthropic's fast, OpenAI's fast and ultrafast, the Codex backend's tiers)
 *  are catalog rows of their own, each naming its base by its `variant` field; a session runs one like any model, the usage says
 *  what really ran and a run at standard speed is priced under the base row. The Codex adapter's `listModels` gives each model's
 *  service tiers for the account. */
/** Earlier: bumped to 0.0.107 (2026-12-03): on Linux the folders the sandbox makes to protect a name (`.vscode`, `.idea`, `.claude/commands`,
 *  `.claude/agents`) and a write root the runtime made are KEPT when a command ends (an empty one may stay in the project); a protected
 *  folder that is gone at the end is said (`heldGone`), one not moved aside because another command is live is said (`notMoved`), and a
 *  write root a deny at or above it keeps read-only is named (`writeRootsReadOnly`, the driver logs it). Write roots bind shallowest first. */
/** Earlier: bumped to 0.0.106 (2026-12-03): on Linux a write root that does not exist yet is made and bound as checked again; one
 *  that can't be made, appears from elsewhere or is not a folder is LEFT OUT of that command's sandbox and the command
 *  still runs, named in `RunCommandResult.writeRootsLeftOut` (`missing` | `appeared` | `not-a-folder`) and in Bash's note
 *  (0.0.105 refused such a command). The host sees the tool's text only: the driver logs the note (`writeRootsLeftOut`).
 *  No other change; the keychain store is unchanged. */
/** Earlier: bumped to 0.0.105 (2026-12-03): in a joined network namespace the command sees the person's own user and group ids and
 *  a host's stages see only `HOME`, `LANG`, `TERM` and a fixed `PATH` (`LOCAL_PORTS_RUNTIME_MIN` opens with this pin); on
 *  Windows a stdio MCP server is looked up on `PATH` x `PATHEXT` and a `.cmd`/`.bat` runs through `cmd.exe` with literal
 *  arguments, command hooks need the host to name a shell (`hookShellPath`), a drive mapped to a share of this computer's
 *  own disk is refused however it is named; on Linux the bubblewrap probe is kept per binary file and a write root with
 *  no recorded identity refuses the command; the MCP client is 2.4 (a cross-origin redirect now fails to connect).
 *  Earlier: bumped to 0.0.104 (2026-12-03): Windows file rules: a `//` rule with a drive holds, the runtime's own floors under a
 *  non-default home apply, a drive-less deny or ask matches on every drive, a path through a drive mapped back onto this
 *  computer is refused, a stream is judged as its file, and a rule that cannot be placed is named once as a `system`
 *  warning at the session's start; Linux: every ordinary write root is bound as probed (`writeRootBind`, a changed root
 *  refused with `WriteRootChangedError`), a stop at or above a home serves nothing, `deniesInServedRoots`, the partial read
 *  mask bounded at 1,024 per command; macOS: the write-side pins inside an `allowWriteWithin` root; Linux: `launcher.networkNamespace`
 *  (not used here yet). No gate moves with this pin.
 *  Earlier: bumped to 0.0.103 (2026-12-02): a deny pattern on a folder reached through a link holds by the link's path and the real
 *  path (macOS and Linux; the file tools too); a READ regex that names no folder is refused (`SandboxConfigError`,
 *  `unwalkable-read-pattern`); a read walk that cannot finish hides only what it did not reach (`unfinishedReadWalks`,
 *  `denyPatternsNotWalkedEverywhere`); a write root that is a live mount point gets nothing created, held or bound inside it
 *  on Linux (`servedRootsRefused`; the stops a host names in `walkStops`); `allowReadWithin` for a host's own glob read
 *  denies. No gate moves with this pin.
 *  Earlier: bumped to 0.0.102 (2026-12-02): `filesystem.allowWriteWithin`, a host's write root inside a plain `denyWrite` the
 *  host names is re-opened (per command too; never under a pattern deny, a protected path or a deny the person or the
 *  policy also set; what stays closed is on the run's result as `writeNotReopened` with a typed code, and in Bash's
 *  note): what writes through a live folder wait for on Linux (`MOUNT_WRITES_RUNTIME_MIN`), still only behind the
 *  mount switch, off in production. A write root inside a deny that lay above every write root, silently open on Linux
 *  before, is closed unless named (MOSS draws none: every root a deny would hold is written out of it). Also
 *  `ruleSandboxPathsFor` on `./sandbox` for hosts.
 *  This pin also brings 0.0.101 (the pin went from 0.0.99 straight here): a per-command `sandboxFor` answer is MERGED with the person's and
 *  the policy's floor (denies unioned, tightenings kept), never replacing it (clover-sdk PR 120): the deny union the
 *  per-command sandbox waits for (`PER_COMMAND_RUNTIME_MIN`), so from this pin `commandSandboxHook` may install one, and
 *  still only behind the mount switch, which stays off in production. The wired `config.sandbox` is never undefined any
 *  more (`{ enabled: true }` plus the recorded floor). Also: literal deny rules and protected files hold for a file's
 *  other names (device and inode), rewind goes through the write check (PR 119).
 *  Earlier: bumped to 0.0.99 (2026-12-02): the per-command sandbox across an embedded Worker (`spawnEmbeddedWorker({ sandboxFor,
 *  sandboxForTimeoutMs, sandboxForEnded })`, the timer and floors run in the Worker, every handed-over descriptor closed
 *  once), `EngineOptions.sandboxForEnded` (once per answer, keyed by the host's own settings object), `SandboxForCall.attempt`
 *  counted per tool call, the runtime's renderers on `./testing` (`buildSeatbeltProfile`, `buildBwrapPlan`; tests only),
 *  and `SandboxSettings.unixSocketRoots` for macOS (clover-sdk PRs 108, 112). Nothing of MOSS's uses them in this bump.
 *  MOSS PASSES NO `unixSocketRoots`: measured on 2026-12-02, on macOS a command can move someone else's socket into a
 *  root and connect to it; the coordinator holds that gate. Do not wire it up from the changelog.
 *  Earlier: bumped to 0.0.98 (2026-12-02): `SandboxSettings.launcher` (outer and inner stages, `launcher.bwrap` equal to
 *  `launcherBwrapPath()`, a ready byte, stages run at their checked real path), `EngineOptions.sandboxFor` (the whole
 *  settings for one spawn, with `sandboxForTimeoutMs`; refused on a throw, a timeout or an unsandboxed result, and when a
 *  host Code broker is bound), and `HostCodeProtection.walkStops` honoured only where the mount table shows a mount
 *  (clover-sdk PRs 106, 107, 109). Nothing of MOSS's uses them in this bump.
 *  Earlier: bumped to 0.0.97 (2026-12-01; 0.0.96 skipped): on a bubblewrap that binds by path (`path-recheck`) the runtime leaves
 *  an allowed folder out of the shell when ANY folder above it is writable by the command (0.0.96: its parent), so
 *  MOSS's own rule for that (`allowsSafeForBindMode`) is gone; macOS nests allows and denies by depth (a session's own
 *  store entry inside `sdk/projects` reads).
 *  Earlier: bumped to 0.0.95 (2026-12-01): `sandbox.filesystem.allowRead` is enforced on both OSes, for the shell, the file
 *  tools and the runtime's own source reads, inside a plain `denyRead` folder the host set (the deepest rule wins), when
 *  the host marks its inline sandbox as its own (`sandboxFromHost: true`, set on every MOSS spawn). A coding session
 *  denies the MOSS home whole and allows its own folders (`homeDenyRead`); a session's folder of copies is allowed inside
 *  a whole `remote-reads/` deny (`withOwnRemoteReads`). Linux binds an allowed folder by its descriptor, or by path with
 *  a re-check on a bubblewrap without `--bind-fd`, the 2024 security update (`linuxAllowBindModeHere`).
 *  Earlier: bumped to 0.0.93 (2026-12-01): a round's concurrent calls start their PreToolUse hooks together (a call's hook can
 *  fire for a call the round then drops, and hooks of different calls overlap), every MCP tools/call carries its call id
 *  as `_meta["clover/toolUseId"]` (`servers.ts` takes it there), and Read refuses a file with a NUL byte as not text.
 *  Earlier: bumped to 0.0.92 (2026-11-28): on Linux a write root inside one whose walk can't finish stays writable when its own
 *  walk covered it (the bot's project under a huge home folder), the roots a command couldn't write are said on every
 *  command (exit 0 too) in Bash's note outside the output cap, the end sweep covers a kept root inside a dropped swept
 *  folder, and a root bound back under a read-denied folder gets its denies mounted again after it.
 *  Earlier: bumped to 0.0.91 (2026-11-27): the runtime's command sandbox as a public subpath (`./sandbox`: a host's run, always
 *  local and required to be sandboxed), which MOSS runs another computer's command in its folder under on Linux; on Linux a
 *  held entry swapped during a command is moved aside by its identity (a link by its target), the new-match sweep is
 *  opt-in per call (`sweepRoots`: MOSS asks it for a peer's call only) and honest (`unswept`, `notMoved`), nothing is ever
 *  deleted, and the end's lines are said outside the command's capped output.
 *  Earlier: bumped to 0.0.90 (2026-11-27): on Linux the held-names patterns are gathered once per command (each prefix
 *  canonicalized once, each pattern only under the prefixes it can match: a host's thousands of patterns took a minute
 *  and left no time to walk); the walk's 3 s starts at its first walk; the working folder's walk first, then the
 *  prefixes smallest first by their last walk, unknown ones on a fair share, so the largest folders are what drop.
 *  Earlier: bumped to 0.0.89 (2026-11-26): on Linux the held-names walk has one budget per command (400,000 entries and 3 s across
 *  every write root, the working folder first) and fails closed: a root it can't finish isn't handed as writable; node_modules
 *  is walked to 64 levels; a held name's quarantine checks its parent against the walk's identity.
 *  Earlier: bumped to 0.0.88 (2026-11-26): on Windows a path outside a file rule's folder is outside it, not an error that denied the call (`path.relative`'s backslash, drive and
 *  8.3 forms); both sides compare in long names; a network or device path (`\\\\server\\share`, `\\\\.\\C:`, `\\??\\`) fails closed with its own reason; a junction inside the root keeps its deny.
 *  Earlier: bumped to 0.0.87 (2026-11-25): a host's PreToolUse hook may answer a call itself (`toolResult`; host hooks only, deny wins,
 *  a toolResult that can't be honoured denies): the bot driver answers a call on another computer's tree path with that computer's
 *  result (lane XC); the turn's abort reaches running PreToolUse hooks.
 *  Earlier: bumped to 0.0.86 (2026-11-25): a host tool named like a built-in gets none of the built-in's automatic approvals (MOSS's
 *  fenced Bash and PowerShell on Windows reach MOSS's own approval handler for every call), and `isReadOnlyShellCommand`
 *  for a host's own shell; the thinking control is sent in the form each row declares (Gemini 4 and the covered Gemini 3.x
 *  rows take a named `thinkingLevel`); Gemini 4 Hydrogen on Vertex.
 *  Earlier: bumped to 0.0.85 (2026-11-24): a host tool that takes a built-in's name (MOSS's `Agent`) is offered exactly as the host defined
 *  it, no built-in decoration added to its schema; the catalog refresh of 2026-11-24 (Gemini 4, Qwen4 Max, Muse Ember and Wonder,
 *  Mistral Large 4, Hy4 and Hy4 Flash on TokenHub, Alibaba prices, uncloseai blocked, the family slots).
 *  Earlier: bumped to 0.0.84 (2026-11-23): the runtime starts and runs a turn on Windows (its temp folder there is the user's own: `TEMP`, then `TMP`, from the
 *  session's environment when under the profile, else `<profile>\AppData\Local\Temp`; a host's `<PREFIX>TMPDIR` is used as given; the uid
 *  owner checks are skipped; the single-name stores refuse a backslash, colon, forbidden character, trailing dot or space, reserved device name).
 *  Earlier: bumped to 0.0.83 (2026-11-18): reasoning is carried natively across a model or provider switch or left out (the pasted-in
 *  `<recovered_reasoning>` text, the summary pass and the decoration records are gone; one `portable` line says the new model does
 *  not see the earlier model's reasoning); a coding agent's `is_error` result is judged by its terminal reason (a provider failure
 *  rejects the prompt with its text, a refusal ends with stop reason `refusal` and its text once); the catalog: Claude Fable 5.2,
 *  GPT-6.2 Sol and Astra, Kimi K3.1 Pro, OpenCode Go.
 *  Earlier: bumped to 0.0.82 (2026-11-17): a tool the request offers as callable is never refused as "not loaded" after the runtime is
 *  reopened on the same session (the load-first gate follows what the request offers); a tool turned off never runs, tested
 *  across reopens.
 *  Earlier: bumped to 0.0.81 (2026-11-17): a tool that goes away and comes back in one session (the person's tool setting, a plugin
 *  updated and approved again) is never offered by a reference to a declaration that is not deferred: it is defined by
 *  value where the row allows, else the tool list starts over; a tool the model still has is never surfaced by reference
 *  from the tool search; a changed definition is compared to what the model has, so it is sent once, not on every request.
 *  Earlier: bumped to 0.0.80 (2026-11-13): edits by the model's strength. The catalog carries a hand-set class per model (strong,
 *  medium, weak; a row with none is weak). A strong or medium model's Edit, Write or NotebookEdit no longer needs a Read
 *  of the file first; a weak model's edit needs the lines it changes read since the file last changed, and is told which.
 *  Earlier: bumped to 0.0.79 (2026-11-12): a path the process can't read denies only that one call. A deny-list place macOS keeps
 *  the process out of (~/Library/Mail without Full Disk Access) still denies itself and its subtree by its spelling and
 *  no longer refuses every other path; a path the permission pre-check can't read (EACCES/EPERM) denies that call, the
 *  turn goes on.
 *  Earlier: bumped to 0.0.78 (2026-11-11): a write whose target is swapped mid-check (EINVAL/ENOTDIR from the path's real-path
 *  read) is replanned, then refused as "moved", never a turn failure; an errno error in a file tool comes back as that
 *  tool's error.
 *  Earlier: bumped to 0.0.77 (2026-11-11): the file tools write the file they checked (resolved once, opened no-follow, verified
 *  before the first byte; task outputs, the checkpoint copy, rewind's restore and delete the same), and
 *  `filesystem.enforceWriteRootsInFileTools`, which every bot-side session sets (`botSandbox`).
 *  Earlier: bumped to 0.0.76 (2026-11-09): the host floor's `**` globs deny at every depth. Before it, the floor wrote a `**`
 *  folder step as a `(?:...)` group, which Seatbelt never matches, so every `**` floor deny held only at its folder's
 *  own level. A host regex with a `(?...)` group is refused now, and Grep checks a file's path before its size.
 *  Earlier: bumped to 0.0.75 (2026-11-09): a compiled fallback for the host-catalog adapters the host doesn't serve.
 *  Through 0.0.74: Bash, Monitor and background Bash sandboxed on Linux with bubblewrap, one auto-allow check for the
 *  engine and the host-code broker (`HostCodePermissionSnapshot.writableRoots`, which `host-code-authority.ts` fills
 *  from the run's own list), and a settings file's sandbox block that can only tighten (MOSS's own sandbox comes
 *  through `Options.sandbox`, the flag tier, which it doesn't touch).
 *  Earlier: bumped to 0.0.72 (2026-11-07, #281's follow-up): the runtime's notification escaping reads a tag's letters through
 *  MOSS's look-alike map (the plugin SDK's `lookalikeOf`, vendored and exported as `./lookalike`, held equal to it by
 *  a test here), as `turn-loop/defuse.ts` does.
 *  Earlier: bumped to 0.0.71 (2026-11-07, F8's review): `Options.notificationPreamble`, the host's line on every task notification
 *  the runtime delivers (folded into a running turn too), and look-alike tags defused in their values; MOSS passes
 *  its "data, not instructions" frame.
 *  Earlier: bumped to 0.0.70 (2026-11-07, A's F8): what a command leaves running is adopted as a background task
 *  (`RunCommandResult.leftBehind`, the macOS process holder named in `MOSS_PROCESS_HOLDER`), and
 *  `sandbox.denyLaunchServices`, which every bot and agent session turns on.
 *  Earlier: bumped to 0.0.69 (2026-11-06, K-M3 and A-M3's follow-up): `Query.stopTask` (0.0.69) and the ACP package (`@waifucave/clover-agent-sdk/acp`), whose `serveAcpAgent`
 *  runs the coding agent as an ACP agent over `query()` (moss-code, 0.0.68).
 *  A-M3's follow-up uses `Query.stopTask(id, { by })` to stop a paused bot's background shells and monitors.
 *  Earlier: bumped to 0.0.67 (2026-11-06, A-M3): a host's plain-named tool may take an unoffered built-in's name
 *  (`shadowBuiltins`: the core's `SendMessage`, `ListAgents`, `TaskStop`, `Agent`), and `Options.hostToolSearch`
 *  keeps deferral on for `Glossary`, which loads tools through `ToolSearch`'s `select:` path.
 *  Earlier: bumped to 0.0.66 (2026-11-06, A-M3's first commit): a code model plugin's turn errors cross the plugin host and
 *  the control wire as plain data (`plainProviderError`), not an empty `{}`.
 *  Earlier: bumped to 0.0.65 (2026-11-06, A-M2's review): a turn's result states its context (`context_tokens`, which the
 *  projector reads), a signing adapter runs over its plugin's `net.fetch`, a keyed fetch refusal is final, an
 *  untrusted plugin's risk and admission are ignored, and Codex's originator is a product token.
 *  Earlier: bumped to 0.0.64 (2026-11-06, A-M2): every provider a model plugin. The catalog built from a host's model plugins
 *  (`catalogFromModelPlugins`), the SDK's family adapters keyless on the keyed fetch, and `Options.modelProviders`:
 *  a session on the host's catalog file, the generic adapters and the adapters the host serves (`model_adapter_*`);
 *  the Codex adapter's explicit `originator`.
 *  Earlier: bumped to 0.0.63 (2026-11-05, A-M1): the SDK is `@waifucave/moss-*` (the repository moved to the
 *  `waifucave` owner); the model adapter interface on the keyed fetch, the catalog row schema and the
 *  conformance kit on them; ToolSearch spells the standing twins from the session's brand (so the daemon's
 *  own twin workaround is gone); a brand's `productVersion` and `installBrandIdentity`.
 *  Earlier: bumped to 0.0.55 (2026-10-20): AskUserQuestion takes free-text questions — `options` may be left out (the user
 *  types the answer), a menu question keeps 2–4 options plus the always-there typed answer, and an optional
 *  `placeholder` hints the box; the daemon's question bridge and every card match it (they land together). Also: a
 *  write root on a case-sensitive volume refuses a command while a letter-case variant of it exists next to it.
 *  Earlier: bumped to 0.0.54 (2026-10-20): a Bash or Monitor command the macOS sandbox refused ends in a
 *  `<sandbox_violations>` block naming each refused operation and path, so the model knows the sandbox stopped it
 *  and can ask to run outside it (Dispatch's `open` failed silently before). Also a sandbox profile fix for a write
 *  root holding `"`, the cold resume of a saved sub-agent, and the Cowork guest pieces (inert here).
 *  Earlier: bumped to 0.0.53 (2026-10-07): a host tool's MCP `image` item reaches the model as an image block (the
 *  `sdk_mcp_call` bridge used to join it into the result's text as base64). This daemon now returns every image a
 *  capability call stages — Computer's and Browser's screenshots — as such an item (`capabilities/server.ts`'s
 *  `resultWithImages`), so the model finally SEES them; on an older runtime that would be base64 text, which is
 *  why the two land together.
 *  Earlier: bumped to 0.0.52 (2026-10-07): a compaction summary ends with claude's "…read the full transcript at: <path>"
 *  paragraph when the model can use it (a main session with a durable transcript whose tools include `Read` —
 *  code and dispatch, never chat), naming the store home's `projects/<key>/<session>.jsonl`; and a fresh process's
 *  compaction records the estimated size as `pre_tokens` instead of 0, so this daemon's `compacted` notice
 *  (projector/index.ts `compactionNoticeText`) states it after a resume too.
 *  Earlier: bumped to 0.0.51 (2026-10-07): catalog only — every `codex-oauth/*` row's context window is 872,000 (the
 *  backend's override ceiling) instead of 272,000 (Codex's own default compaction point), so a session on the
 *  ChatGPT sign-in compacts near 802K rather than 250K, and a switch onto it no longer summarizes a history the
 *  backend could hold (a 329K Dispatch history did). `openai/*` rows keep the API's own windows.
 *  Earlier: bumped to 0.0.50 (2026-10-07): catalog only — GPT-6.1 Sol (`openai/gpt-6.1-sol`, `codex-oauth/gpt-6.1-sol`) joins
 *  the catalog and the `gpt` family's `sol` slot moves to it from gpt-6-sol, so a `sol` pin and the picker's "sol"
 *  facing name now mean 6.1. Its efforts are low..max with no `none` (a session's `"none"` already sends no effort, and
 *  an internal role's `"none"` gets the row's lowest tier, `low`); Codex's default is `low`, the API's `medium`.
 *  Earlier: bumped to 0.0.49 (2026-10-06): a mid-stream Anthropic `error` frame carries the vendor's own message (control
 *  characters collapsed, quoted spans over 40 chars elided, capped at 300) and is classified by its type in the
 *  runtime (bad_request/auth/rate_limit/timeout, else server). That code does not reach this daemon as structure: the
 *  result is still `terminal_reason: "api_error"` with `api_error_status: null`, so `projector/errors.ts` keeps
 *  reading it as `server`, now with the explanation in its bounded (200-char) detail.
 *  Earlier: bumped to 0.0.48 (2026-10-05): Claude 5.x rows (Fable 5.1, Opus 5.5, Sonnet 5.5, Fable 5) request thinking display
 *  "summarized" again (no updates beta), so their reasoning reaches the pill as readable `summary` text titled by the
 *  daemon's rule; readable reasoning summaries are requested for 17 more openai rows, 23 azure, 8 google, 11 vertex and
 *  Opus 4.7/4.8; a 400 refusing `reasoning.summary` (an unverified OpenAI org) is retried once without it (memoised
 *  1 h); no summary is requested at effort "none".
 *  Earlier: bumped to 0.0.47 (2026-10-05, the thinking pill): every provider family's reasoning streams live to the host as the
 *  MOSS-only `system/reasoning_progress` frame (start → delta* → end per block, `kind` summary/update/exposed/hidden,
 *  the last kind wins), which the projector turns into `thinking_delta`/`thinking_block` (`projector/thinking.ts`);
 *  Claude 5.x rows request `display: "updates"`, whose progress-update blocks title the pill.
 *  Earlier: bumped to 0.0.46 (2026-10-05; 0.0.45 was tagged but never published): a spawned runtime stops when its host dies, even
 *  mid-turn -- it watches its parent (`MOSS_HOST_PID`, passed by the wrapper's spawn) and, once the host is gone, kills
 *  every process group it started and exits, so a crashed daemon no longer leaves a session running unsupervised.
 *  Earlier: bumped to 0.0.44 (2026-10-04, user ruling "lets fold the message into the running turn"): host input sent while a
 *  turn runs is FOLDED into that turn just before its next request (after the next tool round), with
 *  `system/host_input_folded` (`SDKHostInputFoldedMessage`, `count` = the host's earliest pending pushes absorbed —
 *  they never get a `result`); a turn stopped by an interrupt, a budget or a hook before that request does not fold;
 *  `UserPromptSubmit` runs per folded prompt (a block ends the fold there) and `/compact` or a resolver-expanded
 *  `/name` ends it. New control `Query.clearQueuedInput()` (`clear_queued_input`) drops every pending push — TaskStop's
 *  clear (`runtime-sdk/fold.ts`).
 *  Earlier: bumped to 0.0.43 (2026-10-03; 0.0.42 was never published): clean-room rewrite of helpers that had mirrored claude's internals (permissions, sandbox, plugins, context, subagents, MCP, store); zero behaviour change, proven by recorded corpora.
 *  Earlier: bumped to 0.0.41 (2026-10-03): `McpSdkServerConfig.concurrentTools` — a host can declare some of its in-process
 *  tools concurrency-safe WITHOUT making them read-only, so several `SpawnSession` calls of one Dispatch round run at
 *  once (as claude runs several `Agent` calls of a round at once); a scheduling statement only, never a
 *  `readOnlyHint` (`capabilities/names.ts`' `concurrent`).
 *  Earlier: bumped to 0.0.40 (2026-10-02): a tool round's results reach the host one `user` frame per call, each as soon as
 *  its call finishes (after its PostToolUse hooks), and a round's READ-ONLY calls run concurrently (completion-order
 *  frames), in both topologies and for subagents; before it the round
 *  crossed in one frame after its last call, so the Mac showed every call of a parallel batch as running until
 *  the slowest was done. The model's side is unchanged (one tool message per round). The projector needs no
 *  change for it and keeps one `tool_result` per call itself (`projector/index.ts`).
 *  Earlier: bumped to 0.0.39 (2026-10-02): `Options.hostMessaging` — a session's `SendMessage` hands the daemon whatever
 *  it cannot resolve in-process (`host_message_send`), and `ListAgents` lists the sessions the daemon names
 *  (`host_message_list`), in both topologies; before it, SendMessage from any session reached no other
 *  MOSS session (`agent/session-messaging.ts` answers both).
 *  Earlier: bumped to 0.0.38 (2026-10-02; 0.0.37 was tagged but never published): the tool-surface rework — claude's `tools` option (chat's and dispatch's allowed
 *  lists), plain-named in-process tools (`toolNames`: `Browser`, `Computer`, `SpawnSession`, …), `deferTools` and the
 *  persisted deferred-tools announcement, `Search` (Exa answer mode) as a runtime built-in, `legacyToolNames`,
 *  `reservedMcpServerNames` enforced for every MCP origin, and the web tools' host-only site icons.
 *  Earlier: bumped to 0.0.36 (2026-09-30): tool results carry images — Read, notebooks and MCP hand the model real image
 *  blocks on every provider (resized to 1568 px, per-request image budgets, text-only models get a short error),
 *  which is what makes code mode's staged `[Image #n]` paths visible to the model; query() never spawns under an
 *  aborted signal.
 *  Earlier: bumped to 0.0.35 (2026-09-29): Claude Sonnet 5.5 in the catalog (anthropic, console, openrouter) with Opus 5.5's
 *  per-message effort, mid-conversation system messages and cache-safe tool changes; `sonnet` now names it.
 *  Earlier: bumped to 0.0.34 (2026-09-28): the catalog refresh (218 providers / 1293 models: fields filled from official
 *  sources, DeepInfra and ~210 missing models, OVHcloud/Crusoe/Tinfoil/Snowflake Cortex/Cloudflare Workers AI, dead
 *  providers blocked, retired rows deprecated) and the SDK's test Keychain isolation.
 *  Earlier: bumped to 0.0.33 (2026-09-27, WS-27): a turn waits, bounded and interruptible, for MCP servers mid-reconnect;
 *  the runtime states each MCP tool call's exact server (`winter_mcp_server` / `mcpServer`), which connector
 *  permissions read; elicitation cancellation reaches `onElicitation`; the catalog's tool evidence and Space Bunny.
 *  Earlier: bumped to 0.0.32 (2026-09-27, WS-25 live gate): the MCP control requests (`mcp_reconnect`, `mcp_toggle`,
 *  `mcp_set_servers`, `mcp_status`) run beside the runtime's input pump, so a reconnect after a sign-in or
 *  sign-out no longer deadlocks on its own `credential_resolve` (it timed out at MCP_TIMEOUT and the server
 *  stayed failed in the open session).
 *  Earlier: bumped to 0.0.31 (2026-09-27, WS-25 live gate): the runtime holds every runtime->host request until its
 *  `type:"init"` handshake is written (a code session with a signed-in OAuth MCP server sent its
 *  `credential_resolve` first and the host refused it), and an alwaysLoad server that needs a host answer
 *  no longer deadlocks startup.
 *  Earlier: bumped to 0.0.30 (2026-09-27, WS-25: MCP OAuth + prompt-free credentials): the `mcp-auth` subpath
 *  (sign-in, refresh, revoke, the Keychain store, the issuer checks, the needs-auth notice), the
 *  `onMcpOAuthRefresh`/`onCredentialResolve` host hooks (a code child resolves every credential over its
 *  control channel and never reads the Keychain), and `Query.reconnectMcpServer`.
 *  Earlier: bumped to 0.0.29 (2026-09-27, security): 0.0.28 plus the compiled `winter` runtime built with
 *  `--no-compile-autoload-bunfig --no-compile-autoload-dotenv`, so a code-session child started in a
 *  user's repository no longer reads that repository's `bunfig.toml` (a `preload` would have run as
 *  MOSS) or `.env`. MOSS's own `compile`/`compile:core` carry the same two flags.
 *  Earlier: bumped to 0.0.28 (2026-09-27, WS-24 follow-ups): the published SDK the WS-24 daemon lanes already
 *  feature-detected against a dev build — a Worker that closes without running its own teardown has its
 *  orphaned process groups reaped (`processGroups()` on `EmbeddedWorkerProcess`); a subagent's forwarded
 *  system frames (hook notices, model switches, compaction, stop) carry `parent_tool_use_id`, so they file
 *  on the child's thread instead of re-keying the main turn; the bash reviewer's model call is actually
 *  aborted when the hook runner's timeout fires its `signal`; and `@waifucave/clover-agent-runtime` exports
 *  its MCP client from a public `./mcp-client` subpath. See 0.0.28's own CHANGELOG for the rest of the
 *  WS-24 list (async hooks, `mcp_server_name`/`mcp_tool_name` on hook inputs, per-provider feature-rejected
 *  persistence, a subagent's own inline MCP servers, …), most of which this daemon does not yet consume.
 *  Before that, bumped to 0.0.27 (2026-09-26, WS-23; 0.0.25 and 0.0.26 were tagged but their release CI stopped at the
 *  test step, so neither was published): every model on the MOSS SDK (xAI Responses, MCP v2, hooks, the
 *  Anthropic hardening + caching, per-message effort, mid-conversation tool changes, the reasoning-state
 *  sidecar, and the embedded runtime `@waifucave/clover-agent-runtime`).
 *  Before that, bumped to 0.0.24 (2026-09-25; 0.0.23 was published the same day but never pinned here): 0.0.23's
 *  first-party provider/model catalog refresh — 213 providers, 1000
 *  models, 22 families (China-region and plan/dialect twins as separate providers, GPT-6 Sol/Luna,
 *  Opus 5.5, Xiaomi MiMo, Tencent TokenHub, the Meta Model API, …); the `gpt` family's sol/luna slots
 *  move to GPT-6 and the `claude` opus slot (+ `opus` alias) to Opus 5.5 — plus 0.0.24's audit fixes and
 *  the MOSS-leg Anthropic adapter fix (effort via `output_config.effort` + adaptive thinking on Claude 4.5+,
 *  per-row thinking/tool_choice rewrites, the block-binding opt-in on Opus 5.5 / Fable 5.1, and dotted
 *  Claude ids sent as their dashed wire id). */
/** Bumped to 0.0.22 (R.4, WS-21 publish, 2026-09-24): the shared `~/.moss/sdk` default home and
 *  `$MOSS_STORE_HOME`, plugins in claude's own format (`hooks.json`, directory marketplaces,
 *  `resolvesWithinPluginRoot`), an MCP tool list rebuilt per request with claude's up-to-2s
 *  first-turn connect wait and an unoffered-tool refusal, recursive subagent scope, and (SDK round 24)
 *  `mapChatMessages` merging consecutive same-role assistant entries so chat-completions-shaped
 *  providers (DeepSeek, zai, OpenRouter, …) accept a turn after a parallel-tool-call batch. Tagged
 *  v0.0.21 first; that release's CI run failed on pre-existing, unrelated test/build defects (no
 *  behavioural change), so the fixed build published as v0.0.22 instead — v0.0.21 was never
 *  published and this pin skips straight to it. */
/** A-M1: NO ROUTER PACKAGE IS INSTALLED ANY MORE (spec §3.3). This names the router release whose code
 *  `runtime-sdk/host/` holds (`winter-runtime-sdk` @ c542420), for `versions.get`'s `pins`
 *  and the staged bundle record, which still carry the field. The history below is that release's.
 *
 *  Bumped to 0.0.16 (2026-10-03): a clean-room rewrite of the frontmatter reader, the rule-path escape,
 *  the MCP server-name normaliser and the metadata projection. There is no behaviour change, and recorded
 *  corpora prove it. The two unreleased WS-24 run-home fixes ship here too: the `.git` search for a
 *  null gitRoot continues above the trusted root, and a project output style never redefines a user's
 *  or a built-in style. No API change.
 *  Earlier: bumped to 0.0.15 (WS-24, 2026-09-27): run-home repository-tier hardening -- a repository-shipped
 *  (git-tracked, symlinked or submodule) `.moss/settings.local.json` is filtered as the project tier,
 *  so it can't raise the permission mode; repository tiers can't set the effort/thinking keys or the
 *  output style, and a project output style never redefines a user or built-in one; repository files
 *  (settings, rules, instructions, output styles, agents) are read without following swapped links.
 *  No API change; built against agent SDK 0.0.28.
 *  Earlier: bumped to 0.0.13 (R.4, WS-21 publish, 2026-09-24): 0.0.12 raised the router's own SDK peer floor
 *  to `>=0.0.21 <0.1.0` and shipped the SV-12/F2 fix — a claude turn's parallel tool-call batch is
 *  spliced back together by `tool_use_id` (siblings, then results after the batch's last assistant
 *  entry) in both `rebuildProviderMessages` and `switchFactsFor`, so a same-session Claude → GPT
 *  switch after a parallel-tool-call turn no longer reaches the provider with an unanswered call —
 *  plus a `deepseek/deepseek-reasoner` catalog rename fix. 0.0.12 was tagged but its release CI
 *  failed on a timing-dependent control (a test asserting claude's own scheduler behaviour, not a
 *  containment failure) and was never published; 0.0.13 loosens that control only and republishes
 *  the same behavioural content — this pin skips 0.0.12 straight to it.
 *  Bumped to 0.0.11 (lane B, 2026-09-23): the router no longer names `<cwd>/.moss` as a local plugin
 *  on the official leg — measured by its own tests, a cloned repository's `hooks/hooks.json` ran on a
 *  Code session's first prompt through it, with no trust decision anywhere — and gained
 *  `OptionsTemplatePolicy.plugins`, through which the daemon hands the SAME skills-only plugin views the
 *  MOSS leg gets. A router below this still names the project dir itself, so this pin is also the
 *  floor.
 *
 *  0.0.10 (the official leg's LIVE permission-mode change): the router's `OfficialQuery`
 *  gained `setPermissionMode(mode)`, so `OfficialSession.setPolicy` can tell a RUNNING claude child
 *  about an approval-mode change instead of waiting for its next incarnation. No floor constant of
 *  the `CONSOLE_AUTH_ROUTER_MIN` kind is needed for it: that pattern exists for a feature whose floor
 *  is ABOVE the current pin, and this pin IS the floor — a router below it does not type-check here
 *  at all, and the installed===REQUIRED gate is what proves the running daemon has it.
 *  0.0.9 (daemon settings surface batch 3) added `OptionsTemplatePolicy.agents?:
 *  Readonly<Record<string, unknown>>` — the router-package wall `official-options.ts`'s own comment
 *  on `OfficialInputDeps.agents` used to name (a router version this low has no field to forward the
 *  daemon's merged subagent definitions through) is CLOSED as of that pin. */
export const REQUIRED_WINTER_RUNTIME_SDK = "0.0.16";
// WS-23: `REQUIRED_CLAUDE_AGENT_SDK`, `installedClaudeAgentSdkVersion` (and the embedded manifest it
// read) and `OFFICIAL_SUBSCRIPTION_AUTH_APPROVED` are gone with the official `claude` leg; the daemon
// no longer depends on `@anthropic-ai/claude-agent-sdk` at all.

/**
 * A.M1: the router is gone (spec §3.3). Its run homes, runtime directory, messaging router and switch
 * review now live in core (`runtime-sdk/host/`), taken from router 0.0.16, so there is no installed
 * router package whose version this could read: always `undefined`, which `versions.get` reports by
 * leaving `installed.winterRuntimeSdk` out. `REQUIRED_WINTER_RUNTIME_SDK` above stays the release the
 * host code came from, for the `pins` field and the staged bundle record that still name it.
 */
export function installedWinterRuntimeSdkVersion(): string | undefined {
  return undefined;
}

/** Host-declared peer versions (router 0.0.2 consults these FIRST — the only answer that works
 *  inside a compiled $bunfs binary, where createRequire cannot resolve a manifest). P8b-4. WS-23: the
 *  MOSS peer is the only one. */
export const MOSS_PEER_VERSIONS: { winterAgentSdk: string } = {
  winterAgentSdk: SDK_VERSION,
};

/**
 * Winter Phase 10a fix wave (F2 corrected design, M-A): the `@waifucave/clover-agent-sdk` floor
 * the console login/logout doors need. Below this floor (measured against the installed 0.0.7) the
 * SDK's `startAnthropicConsoleBrokerLogin`/`logoutAnthropicConsole` spawn `claude auth login
 * --console`/`claude auth logout` — which was measured NOT to write the profile file at all (it
 * mints a Console API key into `CLAUDE_CONFIG_DIR` instead) — rather than the single intended door,
 * `ant auth login --profile moss`. Compared against the COMPILE-TIME PIN
 * (`REQUIRED_WINTER_AGENT_SDK`, above), never a runtime probe of the installed package (F1: that
 * probe always answers `undefined` inside a compiled `$bunfs` binary), so the refusal flips off
 * automatically the moment a pin bump actually raises `REQUIRED_WINTER_AGENT_SDK` to this floor or
 * above.
 */
export const CONSOLE_BROKER_SDK_MIN = "0.0.9";

/**
 * A plain per-component numeric comparison (`"0.0.10"` sorts ABOVE `"0.0.4"`, unlike a
 * lexicographic string compare) — every version this function ever sees is a bare
 * `MAJOR.MINOR.PATCH` triplet (this repo's own pins, the router's own releases), never a
 * pre-release/build-metadata suffix, so nothing fancier is needed. `undefined` (the peer's version
 * could not be resolved at all) is never "at least" anything.
 */
export function versionAtLeast(installed: string | undefined, min: string): boolean {
  if (installed === undefined) return false;
  const a = installed.split(".").map((n) => Number.parseInt(n, 10));
  const b = min.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    if (ai !== bi) return ai > bi;
  }
  return true;
}
