// The engine's sentences are English; the windows say them in Japanese by matching each one whole (the kit's `saidWords`, the settings list's
// labels, the Plugins page's table). This reads every sentence written in the engine, in MOSS's main process and in the bundled plugins, so one that
// is reworded there without its Japanese is reported here, and so is a new refusal written for a person.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Glob } from "bun";
import ts from "typescript";
import { fillsLine } from "@waifucave/moss-plugin-sdk";
import { alertOf, toldOf } from "@waifucave/moss-plugin-sdk/told";
import { alertWords, errorWords, saidWords, setWindowStrings, stepWords, toldWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import said from "../../../packages/plugin-sdk/src/ui/said/en.json" with { type: "json" };
import saidJa from "../../../packages/plugin-sdk/src/ui/said/ja.json" with { type: "json" };
import { UNSAVED } from "../../../packages/core/src/devices/json-file";
import { usedUpNotice, usedUpText } from "../../../packages/core/src/allowance-wait";
import { CONNECTORS, MAC_PARTS, setUpList } from "../../../packages/core/src/registry/connector-list";
import { LOCAL_MODEL_LIMIT } from "../../../packages/core/src/local-model/model";
import { activeCatalog } from "../../../packages/core/src/runtime-sdk/model-plugins/catalog-source";
import { movedText } from "../../../packages/core/src/model-ended";
import { planNearlyUsedWords } from "../../../packages/core/src/bots/own-work";
import { shellFoldersNotice } from "../../../packages/core/src/approvals/shell-grant-watch";
import { holderNoticeText } from "../../../packages/core/src/computers/fenced-executor";
import { CREDENTIAL_NOTICE_TEXT } from "../../../packages/core/src/fence/win-credential-notice";
import { PORTS_NOTICE_TEXT } from "../../../packages/core/src/fence/win-ports-notice";
import { askedByMacos, notAnsweredYet, notOpenedYet } from "../../../packages/core/src/platform/first-open";
import { linkAdvice } from "../../../packages/core/src/fence/win-home-registry";
import { TOO_MANY_HOMES_LINE } from "../../../packages/core/src/fence/mount-homes";
import { PEER_FOLDER_MOVED_TEXT } from "../../../packages/core/src/fence/peer-folder-windows-spawner";
import { heldChangeNotice, placeInWords, putAwayNotice } from "../../../packages/core/src/fence/quarantine-log";
import { personReadRules } from "../../../packages/core/src/fence/person-reads";
import { readRulesUnreadableSentence } from "../../../packages/core/src/fence/person-reads-live";
import { HOST_UNCONFIRMED_NOTICE } from "../../../packages/core/src/host/engine";
import { NO_PACKAGE_LINE } from "../../../packages/core/src/mount/engine-mounts";
import { stuckMountLine } from "../../../packages/core/src/mount/helper-starter";
import { TOKENS_WAITING_SENTENCE } from "../../../packages/core/src/secrets/boot-tokens";
import { cutRulesText } from "../../../packages/core/src/sessions/atomic-file";
import { TWO_RELAYS_NOTICE } from "../../../packages/core/src/sync/relay-mailbox";
import { STEP_PHRASES } from "../../../packages/protocol/src/status-line";
import { compactionNoticeText } from "../../../packages/core/src/projector/index";
import { knownWords } from "../../../plugins/moss/plugins/plugin-index/client/known-words";
import { sentence } from "../../../plugins/moss/plugins/settings/client/listed-words";
import cards from "../../../packages/app-release/src/locales/en.json" with { type: "json" };
import notifier from "../../../plugins/moss/plugins/notifications/locales/en.json" with { type: "json" };
import plugins from "../../../plugins/moss/plugins/plugin-index/locales/en.json" with { type: "json" };
import pluginsJa from "../../../plugins/moss/plugins/plugin-index/locales/ja.json" with { type: "json" };
import settings from "../../../plugins/moss/plugins/settings/locales/en.json" with { type: "json" };
import settingsJa from "../../../plugins/moss/plugins/settings/locales/ja.json" with { type: "json" };

const root = join(import.meta.dir, "../../..");
beforeAll(() => setWindowStrings({ lang: "ja", strings: {} }));
afterAll(() => setWindowStrings({ lang: "en", strings: {} }));

const plain = (text: string): string => (text.slice(0, 1).toLowerCase() + text.slice(1)).replace(/\{\w*\}/g, "{}").replace(/\.$/, "").trim();
const MOST = 64, JAPANESE = /[ぁ-んァ-ヶ一-龠]/;
/** What a piece of code can say, a value in it as `{}`: each branch of a choice for itself. `whole`: only the texts it can really be, no choice left as a value. */
function says(n: ts.Expression, whole = false): string[] {
  if (ts.isStringLiteralLike(n)) return [n.text];
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n)) return says(n.expression, whole);
  if (ts.isConditionalExpression(n)) return [...says(n.whenTrue, whole), ...says(n.whenFalse, whole)];
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...says(n.left, whole), ...says(n.right, whole)];
    if (op === ts.SyntaxKind.PlusToken) return says(n.left, whole).flatMap((a) => says(n.right, whole).map((b) => a + b)).slice(0, MOST);
  }
  if (ts.isTemplateExpression(n)) return n.templateSpans.reduce<string[]>((all, span) => {
    const of = ts.isStringLiteralLike(span.expression) || ts.isConditionalExpression(span.expression) || ts.isParenthesizedExpression(span.expression) || ts.isBinaryExpression(span.expression) ? [...new Set([...(whole ? [] : ["{}"]), ...says(span.expression, whole)])] : ["{}"];
    return all.flatMap((a) => of.map((b) => a + b + span.literal.text)).slice(0, MOST);
  }, [n.head.text]);
  return ["{}"];
}

/** The questions, the sentences and what is wanted, as the engine writes them for a card. */
function forCards(file: ts.SourceFile): [text: string, line: number][] {
  const out: [string, number][] = [];
  const take = (n: ts.Expression): void => { for (const t of says(n, true)) if (/[a-z]{3}/i.test(t.replaceAll("{}", ""))) out.push([t, file.getLineAndCharacterOfPosition(n.getStart()).line + 1]); };
  const visit = (n: ts.Node): void => {
    // A question, wherever it is put together.
    if ((ts.isTemplateExpression(n) || ts.isStringLiteralLike(n)) && says(n).some((t) => /^[A-Z{][^\n]{0,120}\?$/.test(t) && !/^[A-Z]{3,}\b/.test(t))) take(n);
    if (ts.isPropertyAssignment(n)) {
      const name = n.name.getText(file), beside = ts.isObjectLiteralExpression(n.parent) ? n.parent.properties.map((p) => p.name?.getText(file) ?? "") : [];
      if (name === "says") take(ts.isStringLiteralLike(n.initializer) || ts.isTemplateExpression(n.initializer) ? n.initializer : ts.factory.createStringLiteral(""));
      if (name === "does" || (name === "line" && beside.some((p) => ["title", "acts"].includes(p)))) take(n.initializer);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return out;
}

interface Refusal { text: string; code: string; at: string }
/** Every sentence of the sources, and every refusal among them with its place. */
function read(): { all: Set<string>; refusals: Refusal[]; cards: Refusal[] } {
  const all = new Set<string>(), refusals: Refusal[] = [], onCards: Refusal[] = [];
  const globs = ["packages/core/src/**/*.ts", "packages/protocol/src/**/*.ts", "packages/plugin-sdk/src/api/*.ts", "services/shared/telemetry.ts", "apps/moss/src/main/*.ts", "apps/desktop/src/main/*.ts", "plugins/moss/plugins/*/{host,src}/**/*.ts", "plugins/*/{host,src}/**/*.ts"];
  for (const g of globs) for (const found of new Glob(g).scanSync(root)) {
    // Use the same source folders and card checks on Windows and POSIX.
    const path = found.replaceAll("\\", "/");
    if (/\/(tests?|fakes|testing|conformance|cowork)\/|\.test\.|locales/.test(path)) continue;
    const file = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && !ts.isBinaryExpression(n.parent))) for (const t of says(n)) all.add(plain(t));
      if (ts.isNewExpression(n) && n.expression.getText(file) === "ContractError" && n.arguments?.[1] !== undefined) {
        const code = n.arguments[0]!;
        for (const text of says(n.arguments[1])) refusals.push({ text, code: ts.isStringLiteral(code) ? code.text : "", at: `${path}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}` });
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
    if (path.startsWith("packages/core/src/")) if (!/plugin-host\/own-tools|computers\/stdio-mcp/.test(path)) for (const [text, line] of forCards(file).filter(([t]) => !JAPANESE.test(t))) onCards.push({ text, code: "", at: `${path}:${line}` });
  }
  // What a maker's model answers a person is worded in the runtime's own package, as it is installed (bundled: a name used twice has a number). Why it came to nothing is said with the maker's words after it.
  const runtime = dirname(Bun.resolveSync("@waifucave/clover-provider-runtime", join(root, "packages/core")));
  for (const found of new Glob("**/*.js").scanSync(runtime)) {
    const file = ts.createSourceFile(found, readFileSync(join(runtime, found), "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) for (const t of says(n)) all.add(plain(t));
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^(?:why|refused)\d*$/.test(n.expression.text) && n.arguments[0] !== undefined) for (const t of says(n.arguments[0])) if (/[a-z]{3}/.test(t)) all.add(plain(`${t}: {}`));
      ts.forEachChild(n, visit);
    };
    visit(file);
  }
  for (const g of ["plugins/*/moss.json", "plugins/moss/plugins/*/moss.json"]) for (const path of new Glob(g).scanSync(root)) JSON.parse(readFileSync(join(root, path), "utf8"), (_, v: unknown) => { if (typeof v === "string") all.add(plain(v)); return v; });
  return { all, refusals, cards: onCards };
}
const source = read();

test("the scan includes the approval card in the engine and keeps its test fixtures separate", () => {
  expect(source.cards.some(c => c.at.startsWith("packages/core/src/computers/rpc.ts:") && c.text === "Switch to Fully automatic?")).toBe(true);
  expect(source.refusals.some(r => r.at.includes("conformance"))).toBe(false);
});
/** What a plugin's own point says on another plugin's card, as the engine writes it from the point's manifest. */
const pointLines = ["plugins/*/moss.json", "plugins/moss/plugins/*/moss.json"].flatMap((g) => [...new Glob(g).scanSync(root)]).flatMap((path) => {
  const m = JSON.parse(readFileSync(join(root, path), "utf8")) as { name: string | { en: string }; host?: { declares?: Record<string, { title?: string; fills?: { ok: string } }> } };
  return Object.values(m.host?.declares ?? {}).flatMap((p) => p.title !== undefined && typeof p.fills?.ok === "string" ? [fillsLine({ by: typeof m.name === "string" ? m.name : m.name.en, id: path.replaceAll("\\", "/").split("/").at(-2)!, title: p.title, ok: p.fills.ok })] : []);
});
/** What the engine puts together from pieces, by the engine's own functions. */
const NOW = 1_800_000_000_000;
const made = [
  ...pointLines,
  // Speed labels in the settings list come from the model catalog.
  ...activeCatalog().models.flatMap(m => m.variant?.value ? [m.variant.value.label] : []),
  ...[true, false].flatMap((local) => [NOW + 3_600_000, NOW + 9 * 86_400_000].flatMap((until) => { const o = { name: "MOSS Cloud", now: NOW, until, local }, n = usedUpNotice(o); return [usedUpText(o), n.title, n.said]; })),
  ...["manual", "auto"].flatMap((trigger) => [undefined, 180_000].flatMap((pre_tokens) => [[], ["a"], ["a", "b"]].map((uuids) => compactionNoticeText({ trigger, pre_tokens, preserved_messages: { uuids } })))),
  ...(["inferred", "stated"] as const).flatMap((confidence) => { const t = movedText({ models: [{ key: "x/old", displayName: "Old One", successor: { confidence } }] } as never, "x/old", "x/new"); return [t, t.slice(t.indexOf(" has ended. ") + " has ended. ".length)]; }),
].map(plain);
const shape = (text: string): RegExp => new RegExp(`^${plain(text).split("{}").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^]+?")}$`);
const whole = [...source.all], lower = whole.map((t) => t.toLowerCase());
/** Source sentences with a value in them, and enough of their own words to be known by. */
const valued = whole.filter((t) => t.includes("{}") && t.replaceAll("{}", "").length >= 20).map((t) => new RegExp(shape(t).source.replaceAll("[^]+?", "[^]*?"), "i"));
/** The engine writes it with a value where this one has a word ("That {} isn't there any more."). */
const byValue = (line: string): boolean => valued.some((t) => t.test(line));
/** Sentences the engine joins from a value and pieces that stand apart in its sources: here each piece has to be there still. */
const JOINED: ReadonlySet<string> = new Set([
  "You removed an environment that was off. It deletes its copies of these keys and sign-ins when it is next online: {}. If you lost it, change these keys and sign out of these sign-ins at their providers now.",
  "Downloading, {}% of {}",
  "Goes on by itself, {}% of {}",
  "Paused, {}% of {}",
  "You removed an environment from your devices. It held copies of these keys and sign-ins: {}. If that environment is no longer yours, change these keys and sign out of these sign-ins at their providers.",
  "This environment was removed from your devices on another of your environments, so the keys and sign-ins it had from your other environments were removed here: {}.",
  "This environment left your devices, so the keys and sign-ins it had from your other environments were removed here: {}.",
  "This environment was removed from your devices on another of your environments, so the keys it had from your other environments were removed here: {}.",
  "This environment left your devices, so the keys it had from your other environments were removed here: {}.",
  "{} needs you to sign in to {}.",
  "{} needs {}'s screen, and it is locked. MOSS types your password and locks {} again when {} is done.",
  "{} wants its commands to write in {}.",
  "{} can use {} once you have closed it and opened it again.",
  "click and type on {} on {}",
  "start another session on {}",
  "spend money with {} from {}",
  "remove {} worktrees",
  "have you always allow {}",
  "have MOSS ask before {}",
  "search on {}",
  "change files on {}",
  "use a tool on {}",
  "{} wants to search",
  "Always: {} may change {}",
  "Always: {} may change {} on {}",
  "Always: {} may use {}, whatever it is given",
  "Always: {} may use {} on {}, whatever it is given",
  "Always: {} may use {} from {}, whatever it is given",
  "Always: {} may use {} from {} on {}, whatever it is given",
  "edit {} on {}", "turn on {}, which adds {}", "start {} with {}, with your {} key", "start {} with {} of {}, with a key of yours", "start {} with {}, with your {} key, on {}", "start {} with {} of {}, with a key of yours, on {}", "It runs with {}.", "It runs with {}, with your {} key.", "It runs with {} of {}, with a key of yours.",
  "delete this and everything in it{}",
  "request permission{}",
  "(asked as {})",
].map(plain));
/** Written as it is; or a source sentence with the name already in it (a manifest's price); or put together there from its fixed parts. */
const there = (text: string): boolean => {
  const line = plain(text);
  if (source.all.has(line)) return true;
  const of = shape(text);
  if (made.some((t) => of.test(t)) || whole.some((t) => !t.includes("{}") && of.test(t))) return true;
  if (byValue(line)) return true;
  const parts = line.toLowerCase().split("{}").map((p) => p.trim()).filter((p) => /[a-z]{3}/i.test(p));
  return JOINED.has(line) && parts.every((p) => lower.some((t) => t.includes(p)));
};
/** Refusals written as whole sentences that no window shows: a tool's answer to a model, a test's, or one engine's to another. */
const NOT_FOR_A_PERSON: ReadonlySet<string> = new Set([
  "Bash: bad input",
  "The calling session ended.",
  "The calling session's model is unavailable.",
  "A test may not make a chat's folder outside its own temp folder.",
  "Use ProjectMessage.",
  "A chat doesn't message other sessions.",
  "MOSS's coding agent needs its in-process bridge",
  "MOSS's coding agent wasn't started: its options carry host messaging",
  "The calling turn stopped.",
  "The tool left the bridge.",
  "Agent needs a prompt and a worker",
  "Agent needs a root folder here: name one as home/<Environment>/…",
  "AgentModels needs an agent",
  "TaskStop needs the agent's session id",
  "The destination of a result file changed.",
  "The result folder could not be verified.",
  "This environment has no approval for this transfer. Run transfer_files again and answer any approval card.",
  "MakeBot takes a name, and a new bot's own fields only",
  "MOSS is stopping",
  "MOSS's window shows only bots' tabs",
  "MOSS Code's window shows no bot's tab",
  "This browser watch is no longer active.",
  "MOSS's own log needs the capability logs.read, which this plugin's OK doesn't list",
  "This call cannot start a background child. Children cannot start another child.",
  "CSS overrides aren't served on this environment yet: the theme cleaner isn't on main",
  "Expected a whole number between 1 and {}.",
  "Give a prompt and a list of MCP tool names.",
  "A requested tool is unavailable to this session.",
  "The calling tool did not name that model.",
  "The calling session cannot start a background child now.",
  "That model cannot run these tools.",
  "That model is unavailable to this session.",
  "The session stopped.",
  "Expected a new coding member.",
  "That is the person's message; only your own can be changed.",
  "That {} isn't here.",
  "MOSS Code's key is this device's single answer key: device.answerKey.set replaces it",
  "MOSS Code's key is this desktop's single answer key: device.answerKey.set replaces it",
  "Send one microphone frame at a time.",
  "Expected one piece of 24 kHz mono PCM.",
  "Bash: {}",
  "Bash on the folder tree needs a working folder",
].map(plain));
const written = (table: Readonly<Record<string, unknown>>, prefix: string): [string, string][] => Object.entries(table).flatMap(([k, v]) => (k.startsWith(prefix) && typeof v === "string" ? [[k, v] as [string, string]] : []));

/** Questions and lines that no card draws, or that hold a value the engine puts together elsewhere. */
const NOT_ON_A_CARD: ReadonlySet<string> = new Set([
  "{} a routine?", "{} {}, which starts by itself", "{} a routine, which starts by itself", "start {}{}", "turn on {}{}", "run {}{}", "run this plugin{}", "run this command with {}", "send {} to this address", // Each of the values is a row of the table with its own words.
  "The folder {} couldn't be made in your home. Is there a file of that name?", "What should change?",
  "{} agents have started on this task. Go on with more?", "{}% of your plan's current window is used. Start more agents?", "This task has used about {} million tokens so far. Start more agents?", // A question in the conversation.
  "A plugin on another environment may write this file on {}, replacing it whole. Allow it?", "A plugin on another environment may write this file on {}, replacing it whole, and make the folders on the way. Allow it?", // A tool's card: its `what` stays.
].map(plain));

test("both languages hold the same sentences, with the same names in them", () => {
  const ja: Readonly<Record<string, string>> = saidJa.strings;
  expect(Object.keys(ja).sort()).toEqual(Object.keys(said.strings).sort());
  const names = (t: string): string[] => [...new Set(t.match(/\{\w+\}/g) ?? [])].sort();
  expect(Object.entries(said.strings).filter(([k, v]) => JSON.stringify(names(v)) !== JSON.stringify(names(ja[k]!))).map(([k]) => k)).toEqual([]);
});

test("pairing refusals and a failed save say what happened in Japanese", () => {
  expect(saidWords("the other device refused the pairing")).toBe("相手のデバイスがペアリングを拒否しました");
  expect(saidWords("already paired")).toBe("すでにペアリングされています");
  expect(saidWords("the pairing is taken")).toBe("このコードはすでに使用されています");
  expect(saidWords(UNSAVED)).toContain("ディスクの状態を確認してください");
  expect(saidWords("This environment is already paired there. In Settings → Devices there, remove “Studio”, then show a new code and pair again.")).toContain("「Studio」を削除");
});

/** What the agent runtime says by itself (`runtime-warnings.ts`): its sources aren't here. */
const RUNTIME_SAYS = new Set(["moss.kit.said.conversationNotSaved"]);

test("every sentence the kit says in Japanese is still written that way in the engine or a plugin", () => {
  expect(written(said.strings, "moss.kit.said.").filter(([k, v]) => !RUNTIME_SAYS.has(k) && !there(v)).map(([, v]) => v)).toEqual([]);
});

test("a sentence with one word changed is no longer found: a reworded one is reported", () => {
  // One in thirty of them: each is held against the whole of the sources.
  const changed = [...written(said.strings, "moss.kit.said."), ...written(cards.strings, "moss.card.s.")].filter((_, i) => i % 30 === 0).map(([, v]) => {
    const word = [...v.replace(/\{\w+\}/g, " ").matchAll(/[A-Za-z]{4,}/g)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0];
    return word === undefined ? undefined : v.replace(word, `${word}qx`);
  }).filter((v) => v !== undefined);
  expect(changed.length).toBeGreaterThan(40);
  // Where the engine puts that word in as a value, any word is one of its sentences.
  expect(changed.filter((v) => there(v!) && !byValue(plain(v!)))).toEqual([]);
  expect(changed.filter((v) => byValue(plain(v!))).length).toBeLessThan(6);
});

test("every sentence of a card with a name in it is still written that way in the engine", () => {
  const all = written(cards.strings, "moss.card.s.");
  expect(all.length).toBeGreaterThan(200);
  // Where it happens stands behind it, in a value of its own ("run a command" + " on Studio"); a routine's verb stands before it.
  const act = (v: string): string => v.replace(/^\{\w+\} wants to /, "").replace(/,? on \{\w+\}$/, "").replace(/^(?:edit|write|read) a file$/, "{a} a file").replace(/^(?:make|change|delete) a routine$/, "This coding session wants to {a} a routine{b}");
  expect(all.filter(([, v]) => ![v, act(v), `${act(v)}{x}`].some(there)).map(([, v]) => v)).toEqual([]);
});

test("every question and sentence the engine writes for a card has a sentence of its own, never only a shorter one that happens to fit", () => {
  const own = new Set(written(cards.strings, "moss.card.").map(([, v]) => plain(v)));
  // "sign in" after "Fern " is "Fern wants to …" or a sentence that starts with who asks.
  const standIn = new RegExp(`\\b(?:${written(cards.strings, "moss.card.f.").map(([, v]) => v).sort((a, b) => b.length - a.length).join("|")})\\b`, "gi");
  const known = (text: string): boolean => [text, text.replace(/\{\}$/, ""), text.replace(standIn, "{}"), text.replace(standIn, "{}").replace(/\{\}$/, "")].some((t) => own.has(plain(t)) || own.has(plain(`${t}?`)) || own.has(plain(`{who} ${t}`)) || own.has(plain(`{who} wants to ${t}`)));
  expect([...new Set(source.cards.filter((c) => !known(c.text) && !NOT_ON_A_CARD.has(plain(c.text))).map((c) => `${c.at} ${c.text}`))]).toEqual([]);
});

test("the settings list's own Japanese and the Plugins page's stand for sentences the engine and the manifests still have", () => {
  const list = written(settings.strings, "moss.settings.list."), known = written(plugins.strings, "moss.plugin-index.known.");
  expect(list.length).toBeGreaterThan(200);
  expect(known.length).toBeGreaterThan(200);
  // The engine says "at this computer" there: the settings plugin turns it to "environment" first (listed-words.ts).
  expect([...list, ...known].filter(([k, v]) => k !== "moss.settings.list.noticesHelp" && !there(v) && !source.all.has(`{}: ${v}`)).map(([, v]) => v)).toEqual([]);
});

/** A sentence with a word for each value, as a window gets it. */
const filled = (text: string): string => text.replace(/\{\}/g, "Fern");

test("a refusal the engine writes as a whole sentence has its Japanese, or is listed as never shown", () => {
  expect(saidWords("This change needs an approval card.")).toBe("この変更には承認カードが必要です。");
  expect(saidWords("The level was not changed.")).toBe("承認レベルは変更されませんでした。");
  expect(saidWords("This list has more than 10,000 choices. Disable some plugins to shorten it.")).toContain("選択肢が10,000件");
  expect(saidWords("Raising the starting level needs your confirmation.")).toBe("開始時の承認レベルを引き上げるには確認が必要です。");
  expect(saidWords("Choose Ask if risky or Fully automatic.")).toBe("「リスクがある場合に確認」または「全自動」を選んでください。");
  expect(saidWords("This session is archived. Restore it first.")).toBe("このセッションはアーカイブ済みです。先に「復元」を選んでください。");
  expect(saidWords("Studio isn't a file this environment can reach.")).toBe("この環境からStudioを開けません。");
  // What a session says while macOS asks about its program (platform/first-open.ts).
  expect(saidWords(askedByMacos("claude", "Studio"))).toBe("macOSが「claude」を開いてもよいか確認しています。Studioで答えると、続行します。");
  expect(saidWords(notAnsweredYet("claude", "Studio"))).toBe("「claude」は起動していません。macOSは初めて起動する前に確認を求めます。Studioで一度開いてから、もう一度お試しください。");
  expect(saidWords(notOpenedYet("claude"))).toBe("macOSがclaudeを初めて起動する前に確認を求めるため、MOSSは自動では起動しません");
  const missing = source.refusals.filter((r) => /^[A-Z]/.test(r.text) && !NOT_FOR_A_PERSON.has(plain(r.text)) && !JAPANESE.test(saidWords(filled(r.text))));
  expect(missing.map((r) => `${r.at} ${r.text}`)).toEqual([]);
});

test("what the engine puts behind the bell by itself, and a project's rules that were cut short, are said in Japanese with the names in them", () => {
  const away = { by: "Fern", original: "/Users/sam/.zshrc", place: placeInWords(join("Users", "sam", ".zshrc")), id: "q-7" } as never as Parameters<typeof putAwayNotice>[0];
  const held = (more: object) => heldChangeNotice({ ...away, ...more } as never).text;
  const rules = (["macos", "linux", "windows"] as const).flatMap((os) => { const r = personReadRules({ user: ["Read", "Read(~fern/x)", "Read(../x)", "Read(~/a/*.key)", "Read(*.pem)", "Bash(ls)", `Read(${"x".repeat(3_000)})`], userHome: os === "windows" ? "C:\\Users\\sam" : "/Users/sam", sdkHome: os === "windows" ? "C:\\Users\\sam\\.moss\\sdk" : "/Users/sam/.moss/sdk", os }); return [...r.unmapped, ...r.partial].map((u) => u.say); });
  expect(rules.length).toBeGreaterThan(8);
  const lines: [text: string, holds: string[]][] = [
    [TWO_RELAYS_NOTICE, []], [HOST_UNCONFIRMED_NOTICE, []], [CREDENTIAL_NOTICE_TEXT, []], [PORTS_NOTICE_TEXT, []], [PEER_FOLDER_MOVED_TEXT, []], [TOKENS_WAITING_SENTENCE, []], [NO_PACKAGE_LINE, []], [TOO_MANY_HOMES_LINE, []],
    [holderNoticeText({ unswept: ["x"], notMoved: [] } as never), []], [holderNoticeText({ unswept: [], notMoved: [{ path: "x" }] } as never), []],
    [shellFoldersNotice("Fern", ["/a/one", "/a/two", "/a/three", "/a/four"]), ["Fern", "/a/one"]], [stuckMountLine("Studio", "/home/sam/Studio"), ["Studio", "/home/sam/Studio"]],
    [linkAdvice("/a/one"), ["/a/one"]], [cutRulesText("/a/.claude/settings.json"), ["/a/.claude/settings.json"]], [readRulesUnreadableSentence("/a/settings.json", "EACCES"), ["/a/settings.json", "EACCES"]],
    [putAwayNotice(away).text, ["Fern", "/Users/sam/.zshrc", "q-7", "ログインシェル"]], [held({ kind: "replaced" }), ["Fern"]], [held({ kind: "gone" }), ["Fern"]], [held({ kind: "gone", movedTo: "/a/other" }), ["Fern", "/a/other"]],
    ...rules.map((t): [string, string[]] => [t, []]),
  ];
  expect(lines.filter(([t, holds]) => !JAPANESE.test(saidWords(t)) || holds.some((h) => !saidWords(t).includes(h))).map(([t]) => t)).toEqual([]);
  // MOSS Code's bell on an engine that sends no keys: a warning's few words.
  for (const [t, name] of [[planNearlyUsedWords({ usedPercent: 95, plan: "Claude" }).title, "Claude"], ["No internet", ""], ["The local model answers", ""], ["North Old has ended", "North Old"]] as const) expect([t, JAPANESE.test(saidWords(t)), saidWords(t).includes(name)]).toEqual([t, true, true]);
  // The engine sends each with its key, so the sentence that comes with it can be one this build has never read.
  const byKey = (t: string): string => toldWords(toldOf(t), "Words of a later engine.");
  expect(lines.filter(([t, holds]) => !JAPANESE.test(byKey(t)) || holds.some((h) => !byKey(t).includes(h))).map(([t]) => t)).toEqual([]);
  expect(toldWords({ key: "said.aLaterOne" }, "Words of a later engine.")).toBe("Words of a later engine.");
});

test("a system notification goes with the keys of MOSS's own words, and the app says them; a bot's own words and a session's name stay", () => {
  const say = (title: string, body?: string, lang = "ja") => alertWords(lang, { title, ...(body === undefined ? {} : { body }), ...(alertOf(title, body) === undefined ? {} : { told: alertOf(title, body)! }) });
  expect(say("Alpha", "Needs your OK")).toEqual({ title: "Alpha", body: "承認が必要です" });
  expect(say("Alpha", "Sent you a message · 3 unseen")).toEqual({ title: "Alpha", body: "メッセージが届きました・未読3件" });
  expect(say("3 coding sessions", "Garden: needs your OK\nOrchard: is done\nand 2 more")).toEqual({ title: "コーディングセッション3件", body: "Garden：承認が必要です\nOrchard：完了しました\nほか2件" });
  expect(say("Relays", TWO_RELAYS_NOTICE)).toEqual({ title: "中継", body: saidWords(TWO_RELAYS_NOTICE) });
  for (const [title, body] of [["Garden: is done", "I found the tickets."], ["Alpha", "Needs your OK\nand here is why"]] as const) expect(say(title, body)).toEqual({ title, body });
  expect(say("Alpha", "Needs your OK", "en-US")).toEqual({ title: "Alpha", body: "Needs your OK" });
  expect(alertWords("ja", { title: "Alpha", body: "Needs your OK" })).toEqual({ title: "Alpha", body: "Needs your OK" });
});

test("every step a bot's line can say has its key and its Japanese, with the name in it", () => {
  expect(STEP_PHRASES.length).toBeGreaterThan(60);
  const said = STEP_PHRASES.map((p) => { const text = p.replace("{}", "notes.md"); return [text, toldWords(toldOf(text, "step"), "Words of a later engine.")] as const; });
  expect(said.filter(([text, ja]) => !JAPANESE.test(ja) || text.includes("notes.md") !== ja.includes("notes.md")).map(([text]) => text)).toEqual([]);
  // Each its own: a phrase with a name in it doesn't take another's place.
  expect(new Set(STEP_PHRASES.map((p) => toldOf(p.replace("{}", "notes.md"), "step")!.key)).size).toBe(STEP_PHRASES.length);
  expect(stepWords("Using the browser")).toBe("ブラウザを使っています");
});

test("every word the engine and the notifier write for a notification has its key", () => {
  const written = given("packages/core/src/notify/phone-push.ts", new Set(["message", "card", "question", "agent-finished"])).concat(given("packages/core/src/notify/desk-notices.ts", new Set(["question", "card", "failed", "done"])),
    ["message", "card", "question", "routine", "agent"].map((k) => (notifier.strings as Record<string, unknown>)[`moss.notifications.${k}`] as string));
  expect(written).toHaveLength(12);
  expect(written.filter((w) => toldOf(w, "alert") === undefined)).toEqual([]);
});

/** The sentences a file gives under some names (`title`, `help`, `why`). */
function given(path: string, names: ReadonlySet<string>): string[] {
  const file = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true), out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && names.has(n.name.getText(file))) for (const t of says(n.initializer)) if (/[A-Za-z]{2,}/.test(t.replace(/\{\}/g, "")) && /^[A-Z{]/.test(t)) out.push(t);
    ts.forEachChild(n, visit);
  };
  visit(file);
  return [...new Set(out)];
}

test("every title, explanation and choice of the settings list, and every line the voice says beside the microphone, has its Japanese", () => {
  const NAMES: ReadonlySet<string> = new Set(["MOSS", "MOSS Code", "OpenSky"]);
  const list = given("packages/core/src/settings-list/entries.ts", new Set(["title", "help", "hereLine"]));
  expect(list.length).toBeGreaterThan(100);
  setWindowStrings({ lang: "ja", strings: settingsJa.strings });
  // A bot's row is its name and a label ("Fern: model"), a level's is its environment's, and the notices' help is turned to "environment" first:
  // `listedWords` says those three. What stands at the end only on some systems is tried with it and without.
  const ways = (t: string): string[] => [filled(t), t.replaceAll("{}", "35% of 2.5 GB"), filled(t.replace(/^\{\}: /, "")), filled(t.replace(/\{\}$/, "")), filled(t.replace(/\{\}$/, LOCAL_MODEL_LIMIT)), t.replace(/\{\}$/, "").replace("{}", "Ctrl, Alt and Shift"), t.replace("{}", "Command, Option and Shift")];
  const ELSEWHERE = (t: string): boolean => NAMES.has(t) || t === "{}'s level" || t.startsWith("Your system's own notification, while the session");
  expect(list.filter((t) => !ELSEWHERE(t) && !ways(t).some((w) => JAPANESE.test(sentence(w))))).toEqual([]);
  setWindowStrings({ lang: "ja", strings: {} });
  const voice = ["index.ts", "talk.ts"].flatMap((f) => given(`plugins/moss/plugins/voice/host/${f}`, new Set(["why", "note"])));
  expect(voice.length).toBeGreaterThan(20);
  expect(voice.filter((t) => !t.endsWith(": ") && !JAPANESE.test(saidWords(filled(t))))).toEqual([]);
});

test("every connector MOSS knows says what it is, its limit and what the system asks in Japanese on the Plugins page", () => {
  const SERVICES = ["google", "slack", "github", "canva", "google-cloud", "meta", "render"];
  const lines = [
    ...CONNECTORS.flatMap((c) => [c.about, ...(c.limit !== undefined ? [c.limit] : [])]),
    ...[...MAC_PARTS, ...setUpList(SERVICES.map((id) => ({ id: `moss/${id}`, state: "running", enabled: true }) as never))].flatMap((p) => [p.about, p.asks]),
  ];
  expect(lines.length).toBeGreaterThan(90);
  setWindowStrings({ lang: "ja", strings: pluginsJa.strings });
  expect(lines.filter((t) => !JAPANESE.test(knownWords(t)))).toEqual([]);
  setWindowStrings({ lang: "ja", strings: {} });
});

test("a sentence is known with or without its full stop and its capital, a reason inside it is said too, and what isn't known stays", () => {
  expect(saidWords("Not delivered: Studio is off")).toBe("送信されていません：Studioはオフです");
  expect(errorWords(new Error("Error invoking remote method 'moss:call': LayerError: the engine said: That session has ended."))).toBe("そのセッションは終了しています。");
  expect(errorWords(new Error("session.move: this session's folder is on Studio"))).toBe("this session's folder is on Studio");
  expect(saidWords("Fern's own words, as they came.")).toBe("Fern's own words, as they came.");
  setWindowStrings({ lang: "en", strings: {} });
  expect(saidWords("Not delivered: Studio is off")).toBe("Not delivered: Studio is off");
  setWindowStrings({ lang: "ja", strings: {} });
});
