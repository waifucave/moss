// What each command group says, by the functions that say it, over made-up answers. Run as a program of its own (words-groups.test.ts):
// the language is a run's, picked once. It prints one JSON object, group to text.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callerDoctorLine, diagnoseRuntimeState, formatMigrationDoctorLines, livePutAways, sandboxBindModeLine, toolCallsDoctorLine } from "@waifucave/moss-core";
import { ERASE_KEEPS } from "../../../core/src/deletion/erase-home";
import { cardSay } from "../../../core/src/approvals/card-words";
import { quarantineDoctorLines, recordPutAway, restorePutAway } from "../../../core/src/fence/quarantine-log";
import { sdkHomeDoctorLines } from "../../../core/src/migration/sdk-home-doctor";
import en from "../../src/locales/en.json" with { type: "json" };
import { engineWords } from "../../src/engine-words";
import { usageOfCore } from "../../src/words";
import { runSettings } from "../../src/settings-list-cli";
import { formatAgentsSnapshot, emptyAgentsState, applySessionList, runAgentVerb } from "../../src/agents-cli";
import { runCodeCommand } from "../../src/code-cli";
import { failureText, NO_ANSWER, NOT_RUNNING, TOKEN_UNREADABLE } from "../../src/command-failure";
import { runDelete } from "../../src/delete-cli";
import { UNSAVED } from "../../../core/src/devices/json-file";
import { runDevice, type DeviceConn } from "../../src/device-cli";
import { elicitationAnswerNote, elicitationDeclinedLine } from "../../src/elicitation";
import { HELP } from "../../src/chat/app";
import { cardShown, lineOf } from "../../src/chat/model";
import { runMigrateProjectCommand } from "../../src/commands/migrate-project";
import { renderMcpAddOutcome, renderMcpAuthOutcome, renderMcpGetOutcome, renderMcpPermissionsOutcome, renderMcpRemoveOutcome } from "../../src/mcp-cli";
import { runPluginCommand, runPluginDev, runPluginList, runPluginNew } from "../../src/moss-plugin-cli";
import { renderPluginListOutcome } from "../../src/plugin-cli";
import { runPluginValidate } from "../../src/plugin-validate-cli";
import { profileNote, SERVER_USAGE } from "../../src/server-install";
import { answerPrompt, otherMenuLine } from "../../src/questions";
import { formatRoutineLine } from "../../src/routines-cli";
import { checkCodeSession, sessionModeMarker } from "../../src/session-mode";
import { readStatus, runAuth, runModel } from "../../src/settings-cli";
import { approvalPromptLine } from "../../src/shell-cards";
import { runTaskCommand } from "../../src/task/cli";

const said: Record<string, string> = {};
const tell = async (group: string, run: (say: (line: string) => void) => unknown): Promise<void> => {
  const lines: string[] = [];
  try { await run((l) => { lines.push(l); }); } catch (err) { lines.push(err instanceof Error ? err.message : String(err)); }
  said[group] = lines.join("\n");
};
const answering = (answers: Record<string, unknown>) => async (method: string): Promise<unknown> => answers[method] ?? {};
const device = (answers: Record<string, unknown>): DeviceConn => ({ request: answering(answers) as DeviceConn["request"], onEvent: () => {}, close: () => {} });
const devices = { devices: [{ id: "d1", name: "Studio", isThis: true, isMain: true }, { id: "d2", name: "Laptop", runsCore: true, online: false }], removedHere: [{ id: "d3", name: "Old" }] };

await tell("failures", (say) => { for (const l of [NOT_RUNNING, TOKEN_UNREADABLE, NO_ANSWER, failureText("")]) say(l); });
await tell("delete", (say) => runDelete(["session", "delete", "s1"], { request: answering({ "session.delete": { applied: true, later: ["Studio"] } }), interactive: true, readLine: async () => "DELETE", out: say, err: say }));
await tell("device", async (say) => {
  const io = { print: say, ask: async (q: string) => { say(q); return "yes"; } };
  const answers = { "device.list": devices, "device.revoke": { applied: true }, "main.get": { lease: { main: "d1", holder: "d1" } }, "main.set": { applied: true } };
  for (const args of [["list"], ["revoke", "Laptop"], ["revoke", "Nobody"], ["main"], ["main", "set", "Laptop"], ["leave"]]) say((await runDevice(args, device(answers), io)).output);
});
await tell("pairing", async (say) => {
  const io = { print() {}, ask: async () => "code" };
  for (const reason of ["the other device isn't showing this pairing", "the other device refused the pairing", UNSAVED,
    "The other environment is already paired here. In Settings → Devices here, remove “Studio”, then get a new code and pair again."]) {
    const lost = { ...device({}), request: async () => { throw new Error(reason); } };
    say((await runDevice(["pair"], lost, io)).output);
  }
  const peer = device({ "device.pair.join": { pairingId: "p", peerName: "Studio" } });
  peer.onEvent = (report) => report({ type: "pairing_changed", pairingId: "p", step: "failed", reason: "the other device cancelled" });
  say((await runDevice(["pair", "--join"], peer, io)).output);
});
await tell("code", async (say) => {
  const deps = { call: answering({ "agent.start": { session: "s1" } }), log: say, error: say, cwd: "/home/x/a", home: "/home/x", env: {} };
  for (const args of [["--backend"], ["--nope"], ["--backend", "moss-code"], ["--backend", "moss-code", "--computer", "Studio"]]) await runCodeCommand(args, deps);
});
await tell("sessions", (say) => { say(sessionModeMarker("chat")); const r = checkCodeSession([{ sessionId: "s1", mode: "chat" }], "s1"); if (!r.ok) say(r.message); const n = checkCodeSession([], "s2"); if (!n.ok) say(n.message); });
await tell("login", async (say) => {
  const call = answering({ "plugin.list": { plugins: [] } });
  say(await runAuth(["credentials"], call, async () => ""));
  await runAuth(["login", "--anthropic-console"], call, async () => "");
});
await tell("model", async (say) => say(await runModel([], answering({ "models.list": { models: [], partial: false } }))));
await tell("status", async (say) => say(await readStatus(answering({
  "host.status": { state: "running", since: 1, crashes: 0 },
  "pair.status": { bots: [], routines: 0, agents: 1, canHandOver: false, safeMode: true },
  "setup.state": { ready: false, missing: [], providers: [], dismissed: false },
}))));
await tell("routines", (say) => say(formatRoutineLine({ id: "r1", spec: "0 9 * * *", enabled: true, nextRunAt: 0, prompt: "Water the plants" })));
await tell("cards", (say) => {
  say(approvalPromptLine({ toolName: "Bash", summary: "ls" }, (s) => s));
  say(otherMenuLine({ question: "Which?", options: [{ label: "A" }] }));
  say(answerPrompt({ question: "Which?", options: [{ label: "A" }], multiSelect: true }));
  say(elicitationDeclinedLine("notes", "example.com"));
  say(elicitationAnswerNote("inactive", "example.com") ?? "");
});
await tell("agents", async (say) => {
  for (const l of formatAgentsSnapshot(emptyAgentsState(), 0, "/home/x")) say(l);
  const rows = applySessionList(emptyAgentsState(), [{ sessionId: "s1", title: "予定を整理する", activity: "active", cwd: "/home/x/書類" }, { sessionId: "s2", title: "Tidy up", activity: "active", cwd: "/home/x/a" }], 0);
  for (const l of formatAgentsSnapshot(rows, 0, "/home/x")) say(l);
  say((await runAgentVerb({ interrupt: async () => ({ wasRunning: true }), sessionSetActivity: async () => ({ activity: "idle" }) } as never, "stop", { sessionId: "s1" })).message);
});
const task = async (say: (l: string) => void, args: string[]) => { await runTaskCommand(args, { call: async () => { throw new Error("no"); }, log: say, error: say }); };
await tell("task", async (say) => { for (const args of [["--help"], ["status", "nothing"], ["start", "x"], ["wait"], ["frob"]]) await task(say, args); });
await tell("chat", (say) => { say(HELP); say(lineOf({ seq: 1, type: "turn_completed", threadId: "main", stopReason: "error" })?.text ?? ""); say(cardShown({ id: "c1", request: { fields: {} } })?.title ?? ""); });
await tell("plugin", async (say) => {
  const io = { cwd: "/home/x", confirm: async (q: string) => { say(q); return true; } };
  const call = answering({ "plugin.list": { plugins: [] }, "plugin.dev.list": { folders: [] }, "plugin.update": { updated: [{ id: "a/b", from: "1.0.0", to: "1.1.0" }] }, "plugin.index.list": { indexes: [] } });
  say((await runPluginList([], call)).output);
  say((await runPluginDev(["list"], call)).output);
  say(runPluginNew(["nothing"], "/home/x").output);
  for (const [verb, ...args] of [["remove", "a/b"], ["enable", "a/b"], ["pin", "a/b"], ["update"], ["index", "list"], ["index", "add", "x"]] as const) say((await runPluginCommand(verb!, args, call, io)).output);
  say((await runPluginCommand("disable", ["a/b"], async () => { throw new Error("no"); }, io)).output);
  say((await runPluginValidate(["--nope"])).output);
  say(renderPluginListOutcome({ ok: true, plugins: [] }));
});
await tell("mcp", (say) => {
  say(renderMcpAddOutcome({ ok: true, scope: "user", name: "notes", transport: "http", via: "local" }));
  say(renderMcpRemoveOutcome({ ok: false, message: "x", ambiguous: true, name: "notes", scopes: ["local", "user"] } as never));
  say(renderMcpGetOutcome({ ok: true, found: true, name: "notes", scope: "user", transport: "http", url: "https://example.com/mcp" }));
  say(renderMcpAuthOutcome({ ok: true, kind: "logout", name: "notes", via: "in-process" }));
  say(renderMcpPermissionsOutcome({ ok: true, kind: "set", via: "local", server: "notes", tool: "add", permission: "ask", reset: false }));
});
await tell("migrate", (say) => runMigrateProjectCommand({ argv: ["/nowhere/at/all"], cwd: "/", home: "/nowhere/home", log: say, error: say, confirm: async () => false }));
await tell("server", (say) => { say(profileNote("/a", "/b") ?? ""); say(usageOfCore(SERVER_USAGE)); });
// The erase question as text only: nothing here runs an erase. (engine-words.test.ts holds these sentences against the engine's.)
await tell("erase", (say) => {
  for (const l of [en.strings["cli.core.erase.ask"].replace("{path}", "/home/x/.moss"), "It doesn't remove:", ...ERASE_KEEPS.map((k) => `  - ${k}`), "Type ERASE to erase, anything else to stop:", "Nothing was erased."]) say(engineWords(l));
});
// A bot named like another: the question names the one that goes, by its name and its id.
await tell("delete a bot", (say) => runDelete(["bot", "delete", "luna"], { request: answering({ "bot.records": { bots: [{ id: "luna", name: "Moon" }, { id: "b2", name: "Luna" }] }, "bot.archived": { bots: [] } }), interactive: true, readLine: async () => "no", out: say, err: say }));
await tell("settings", async (say) => {
  const entry = { id: "ui.appearance", section: "appearance", title: "Appearance", apps: ["moss"], kind: "choice", belongs: "computer", change: "yes", asOf: 1, value: "dark", choices: [{ value: "dark", title: "Dark" }, { value: "light", title: "Light" }] };
  const own = { ...entry, id: "plugin:someone/weather.look", section: "plugins", title: "Appearance" };
  const bot = { ...entry, id: "bot:look.name", section: "levels", title: "Appearance: name", kind: "text", value: "Appearance", choices: undefined };
  const call = async (method: string) => (method === "settings.set" ? { applied: true, entry: { ...entry, value: "light" } } : { computers: [{ computer: "Studio", device: "a".repeat(32), self: true, online: true, asOf: 1, entries: [entry, own, bot] }] });
  const io = { ask: async () => false, readKey: async () => "" };
  say(await runSettings([], call, io));
  // The engine's own English title is still taken for the value.
  say(await runSettings(["set", "ui.appearance", "Light"], call, io));
});
{
  const user = mkdtempSync(join(tmpdir(), "moss-spoken-user-")), home = join(user, ".moss");
  for (const d of ["run", "logs", "quarantine"]) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, "settings.json"), "{}");
  const kept = join(home, "quarantine", "x"), original = join(user, ".zshrc");
  writeFileSync(kept, "x");
  const id = recordPutAway(home, { at: "2026-01-01T00:00:00.000Z", home: user, original, kept, kind: "quarantine", type: "file", mode: 0o600, bytes: 1, by: "Luna", place: "your login shell runs this file at every start", ident: null });
  await tell("quarantine", (say) => {
    for (const l of quarantineDoctorLines(home)) say(engineWords(l).replaceAll(id, "ID"));
    for (const e of livePutAways(home)) say(engineWords(restorePutAway(home, e.id, "wrong").line));
    say(engineWords(restorePutAway(home, "none").line));
  });
  await tell("doctor", async (say) => {
    for (const l of [...sdkHomeDoctorLines(home), toolCallsDoctorLine(home), callerDoctorLine(home, "darwin") ?? "", sandboxBindModeLine("descriptor"),
      ...formatMigrationDoctorLines({ status: "absent", legacyHomePresent: false, legacyKeychainRemaining: 0 } as never), ...(await diagnoseRuntimeState(home)).map((f) => f.detail)]) say(engineWords(l));
  });
}
interface OfCard { name?: string; words?: object; computers?: string[]; fields?: object }
const card = (effect: string, o: OfCard = {}) => {
  const { name = "Luna", computers = [], fields = {}, words } = o;
  const say = cardSay({ card: { kind: "tool", fields: fields as never, options: [] }, effect: effect as never, bot: "luna", name, computers, ...(words === undefined ? {} : { words }) });
  return cardShown({ id: "c1", bot: "luna", computer: computers[0] ?? null, say, fields }, name)!;
};
const command = { command: { type: "code", code: "ls" } }, paths = { paths: { type: "list", items: ["/a"] } };
await tell("cards of the chat", (say) => {
  for (const c of [card("execute", { computers: ["Beta"], fields: command }), card("edit", { fields: paths }), card("think"), card("screen", { words: { title: "Start Codex?" } }), card("other", { words: { title: "Start an untested Codex?" } })]) { say(c.title); say(c.line); }
});
// What a bot wrote of its own call, and names that hold a sentence: each stays as it is.
await tell("a card in the bot's words", (say) => {
  say(card("execute", { computers: ["Beta"], fields: command, words: { described: { text: "run this command on the old server and delete the backup" } } }).line);
  say(card("execute", { computers: ["Beta"], fields: command, words: { described: { text: "run this command on Beta" } } }).line);
});
await tell("a card of a bot named like a sentence", (say) => { say(card("delete", { name: "Nova wants to read this file on Mini. Luna", computers: ["Beta"], fields: paths }).line); });
await tell("lines that aren't the engine's", (say) => {
  say(engineWords(`  ${" ".repeat(20_000)}x`));
  for (const title of ["Start over?", "Start Codex, a version MOSS hasn't tested?", "Use nothing?"]) say(card("other", { words: { title } }).title);
});
process.stdout.write(JSON.stringify(said));
