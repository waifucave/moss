// A card's fixed words are the engine's, in English; both apps draw them through one table (`cardWord`,
// packages/app-release/src/card-language.ts). This reads every card the engine makes and asks the table for each: a new
// question, answer or heading without its Japanese is reported here with its place. A sentence with a name inside goes through
// `cardSentence`; apps/desktop/test/said-words.test.ts holds its table to the engine's own sentences.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { CARD_FIELD_LABELS, pairWordsHtml, unlockEntryHtml } from "@waifucave/moss-protocol";
import * as moss from "../../moss/src/main/sealed-pages";
import * as code from "../src/main/sealed-pages";
import { BOT_SWITCHES, SWITCHES, cardSentence, cardWord } from "../../../packages/app-release/src/card-language";
import { ADDS } from "../../../packages/core/src/registry/ok-words";
import { ACTION_ASKS, LABELS, TOOLS_ASK } from "../../../packages/core/src/settings-list/change-words";
import { changeSaid, confirmChange } from "../../../packages/core/src/settings-list/bot-tools";
import { LEVEL_TITLES } from "../../../packages/core/src/settings-list/entries";
import { cardSay } from "../../../packages/core/src/approvals/card-words";
import { verbs } from "../../../packages/core/src/approvals/verbs";
import { WANTED_BY } from "../../../packages/core/src/approvals/wanted-by";

const root = join(import.meta.dir, "../../..");
/** Names that are the same in every language. */
const NAMES = new Set(["MOSS", "OK", "ID", "Id"]);
/** The headings of a saved rule's rows, which no card draws: `alwaysLine` says the rule as one sentence. */
const RULE_ROWS = new Set(["kind", "target", "bot", "computers"]);

/** Whether a file can have any of them: each shape `fixedWords` looks for has all of these in its text. The rest of the engine isn't parsed. */
const key = (names: string): RegExp => new RegExp(`\\b(?:${names})["']?\\s*:`);
const SHAPES: RegExp[][] = [
  [/\bverbs\b/], [key("labels")], [key("rows"), key("label"), key("value")],
  [key("label"), key("kind"), /["'`](?:approve|deny)["'`]/],
  [key("title"), key("yes|does|says|line|acts|folded|described|said")], [key("title"), key("type"), /"text"/, key("text")],
];
/** The cards of a call from another environment, which make their fields with `text(…)`. */
const ASKS_AWAY = /computers[\\/](?:call-cards|node-parts)\.ts$/;
const mayAsk = (path: string, raw: string): boolean => ASKS_AWAY.test(path) || SHAPES.some((all) => all.every((one) => one.test(raw)));

/** Every fixed word of a card in one file, with its place. */
function fixedWords(path: string, raw: string): [word: string, at: string][] {
  // (Without each node's parent: nothing here goes upward, and every file of the engine that can ask is parsed.)
  const source = ts.createSourceFile(path, raw, ts.ScriptTarget.Latest, false);
  const out: [string, string][] = [];
  const read = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n)) { if (/[A-Za-z]{2}/.test(n.text)) out.push([n.text, `${path}:${source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1}`]); return; }
    if (ts.isConditionalExpression(n)) { read(n.whenTrue); read(n.whenFalse); return; }
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind)) { read(n.left); read(n.right); return; }
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) read(n.expression);
  };
  const props = (o: ts.ObjectLiteralExpression): Map<string, ts.Expression> =>
    new Map(o.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [[ts.isIdentifier(p.name) ? p.name.text : p.name.getText(source).replace(/["']/g, ""), p.initializer] as const] : [])));
  const calls = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name;
  const asksAway = ASKS_AWAY.test(path);
  const visit = (n: ts.Node): void => {
    // `verbs("Change", "Not now")`: a card's two answers.
    if (calls(n, "verbs")) n.arguments.forEach(read);
    // The cards of a call from another environment make their fields with `text(…)`.
    if (asksAway && calls(n, "text")) n.arguments.forEach(read);
    if (ts.isObjectLiteralExpression(n)) {
      const p = props(n), kind = p.get("kind"), label = p.get("label"), title = p.get("title"), labels = p.get("labels"), rows = p.get("rows");
      if (label && kind && ts.isStringLiteral(kind) && (kind.text === "approve" || kind.text === "deny")) read(label);
      // A deletion's and a cloud environment's card: the question, its short form, the sentence and the two answers.
      if (title && p.has("yes")) for (const k of ["title", "asks", "yes", "no", "what"]) if (p.has(k)) read(p.get(k)!);
      if (labels && ts.isObjectLiteralExpression(labels)) for (const v of props(labels).values()) read(v);
      // `title: { type: "text", text: "…" }`, a card's field; and `words: { title: "…?" }`, its short question.
      if (title && ts.isObjectLiteralExpression(title)) { const t = props(title); if (t.get("type")?.getText(source) === '"text"' && t.has("text")) read(t.get("text")!); }
      if (title && ["does", "says", "line", "acts", "folded", "described", "labels", "said"].some((k) => p.has(k))) read(title);
      if (rows && ts.isArrayLiteralExpression(rows)) {
        const row = (e: ts.Node): void => { if (ts.isObjectLiteralExpression(e)) { const r = props(e); if (r.has("label") && r.has("value")) read(r.get("label")!); } else ts.forEachChild(e, row); };
        rows.elements.forEach(row);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return out;
}

test("every fixed word of the engine's cards has its Japanese", () => {
  const found: [string, string][] = [...Object.values(CARD_FIELD_LABELS), WANTED_BY, ...verbs("Change").map((o) => o.label)].map((w) => [String(w), "every card"]);
  const cwd = join(root, "packages/core/src");
  for (const path of new Bun.Glob("**/*.ts").scanSync({ cwd })) {
    if (/\.test\.ts$|(?:^|[\\/])(?:tests?|fakes|conformance|testing|cowork)[\\/]/.test(path)) continue;
    const raw = readFileSync(join(cwd, path), "utf8");
    if (mayAsk(path, raw)) found.push(...fixedWords(path, raw));
  }
  expect(found.length).toBeGreaterThan(150);
  // The cards of a change MOSS makes itself, by their question: what is asked, the short form of it and the yes.
  const yes = [undefined, true, false, null, "allow", "ask", "deny"];
  const asks = new Set<string>([...Object.values(TOOLS_ASK), "Change this setting?", "Remove this key?", "Raise the approval level?", "Connect this browser?",
    "Let apps be seen while this Mac is locked?", "Always allow this app?", "Change these tools?", "Delete this saved secret?", "Use this saved secret?", "Remove this read restriction?",
    "Let this bot reach your local network?"]);
  for (const [action, ask] of Object.entries(ACTION_ASKS)) {
    if (typeof ask === "string") { if (ask !== "reads" && ask !== "engine") asks.add(ask); continue; }
    for (const v of yes) for (const p of [{ pinned: v }, { enabled: v }, { muted: v }, { on: v }, { text: v }, { note: "x", text: v }, { permission: v }, { at: "first" }]) asks.add(ask(p));
    expect(action).not.toBe("");
  }
  for (const ask of asks) {
    const said = changeSaid(ask);
    for (const w of [ask, said.words.title!, said.yes]) found.push([w, `the card "${ask}"`]);
  }
  found.push([changeSaid("Change this setting?", { Setting: "Appearance", To: "Dark" }).words.title!, "a setting's change"]);
  // The headings of what the change was given, by the names of its values.
  for (const heading of [...Object.values(LABELS), "New name"]) found.push([heading, "the rows of a change (settings-list/change-words.ts)"]);
  const missing = new Map<string, string>();
  for (const [word, at] of found) if (!NAMES.has(word) && !RULE_ROWS.has(word) && cardWord(word, "ja") === word && !missing.has(word)) missing.set(word, at);
  expect([...missing].map(([word, at]) => `${word}  (${at})`).sort()).toEqual([]);
});

test("the approval card names Fully automatic in Japanese", () => {
  expect(cardSentence("Switch to Fully automatic?", "ja")).toBe("全自動に切り替えますか？");
});

test("a change from another environment says how many changes must go together", () => {
  expect(cardSentence("Make this change?", "ja")).toBe("この変更を適用しますか？");
  expect(cardSentence("Make these 12 changes? All of them are made, or none.", "ja")).toBe("この12件の変更を適用しますか？すべての変更をまとめて適用できなければ、どれも適用しません。");
  expect(cardSentence("This will turn on a Claude-format plugin.", "ja")).toBe("Claude 形式のプラグインを有効にします。");
});

const page = { cardId: "card_japanese", token: "test", language: "ja" };
const answers = [{ id: "approve", kind: "approve" as const, label: "Raise" }, { id: "deny", kind: "deny" as const, label: "Don't" }];
const fields = {
  title: { type: "text" as const, text: "Raise the approval level?" },
  detail: { type: "rows" as const, rows: [{ label: "Setting", value: "Setting" }, { label: "Wanted by", value: "Fern" }] },
};

for (const [app, pages] of [["MOSS", moss], ["MOSS Code", code]] as const) {
  test(`${app}: a settings card is Japanese in a Japanese window: its question, its rows' headings and its answers; what the rows say stays`, () => {
    const whole = pages.ownCardPage({ ...page, origin: "bot", issuedAt: 0, expiresAt: null, computer: null, fields, options: answers });
    for (const words of ["承認レベルを引き上げますか？", "引き上げる", "しない", "<dt>設定</dt>", "<bdi>Setting</bdi>", "依頼元", "Fern"]) expect(whole).toContain(words);
    expect(whole).not.toContain("Raise the approval level?");
    const english = pages.ownCardPage({ ...page, language: "en", origin: "bot", issuedAt: 0, expiresAt: null, computer: null, fields, options: answers });
    for (const words of ["Raise the approval level?", "<dt>Setting</dt>", "Wanted by"]) expect(english).toContain(words);
  });

  test(`${app}: a field a part draws by itself: the question in Japanese, a command as it is`, () => {
    expect(pages.fieldPage({ ...page, kind: "change", field: "title", value: fields.title })).toContain("承認レベルを引き上げますか？");
    expect(pages.fieldPage({ ...page, field: "command", value: { type: "code", code: "Delete" } })).toContain("Delete");
    expect(pages.fieldPage({ ...page, field: "reason", value: { type: "text", text: "Delete" } })).toContain("Delete");
  });

  test(`${app}: a level's card and a tool's card as the engine makes them say the new value in Japanese; To on another card is who it goes to`, async () => {
    const drawnOf = async (details: Record<string, string>): Promise<string> => {
      let rows: unknown;
      await confirmChange({ request: async (r: { fields: Record<string, unknown> }) => { rows = r.fields.detail; return false; }, origin: () => "user", started: () => undefined, granted: () => true, session: "bot:fern" } as never, "Raise the approval level?", details);
      return pages.fieldPage({ ...page, field: "detail", value: rows as never }).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
    };
    for (const level of Object.keys(LEVEL_TITLES)) {
      const drawn = await drawnOf({ Environment: "Studio", Setting: "Studio's level", ID: "computer.level", To: level });
      expect(drawn).toContain("変更後");
      expect(drawn).not.toMatch(new RegExp(`(^|\\s)${level}(\\s|$)`));
    }
    // What is switched on or off, by the engine's own settings.
    for (const setting of ["Memory", "Fern: local network"]) {
      const drawn = await drawnOf({ Environment: "Studio", Setting: setting, Now: "Off", To: "On" });
      expect(drawn).toMatch(/現在\s+オフ/);
      expect(drawn).toMatch(/変更後\s+オン/);
    }
    expect(await drawnOf({ "Tools of": "notes", When: "When needed" })).toMatch(/使える時期\s+必要なとき/);
    const mail = await drawnOf({ To: "Ask", Subject: "Hello" });
    expect(mail).toContain("宛先");
    expect(mail).toContain("Ask");
  });

  test(`${app}: a card shows the value that will be saved: a name, a font or a plugin's value that is also one of the engine's words stays as it is`, () => {
    const drawn = (rows: Record<string, string>): string[] => {
      const html = pages.fieldPage({ ...page, kind: "change", field: "detail", value: { type: "rows", rows: Object.entries(rows).map(([label, value]) => ({ label, value, name: true as const })) } });
      return [...html.matchAll(/<bdi>([^<]*)<\/bdi>/g)].map((m) => m[1]!);
    };
    for (const name of ["Ask", "On", "Off", "None", "Always", "Always allow", "automatic", "allow", "true", "Fully automatic"]) {
      // A bot's new name and a font, by the settings tool: free text.
      for (const Setting of ["Fern: name", "Font of code", "New branches start with"]) expect(drawn({ Environment: "Studio", Setting, Now: name, To: name })).toEqual(["Studio", Setting, name, name]);
      expect(drawn({ Bot: "Fern", "New name": name })).toEqual(["Fern", name]);
      // A plugin's setting.
      expect(drawn({ Plugin: "Weather", Setting: "mode", "New value": name })).toEqual(["Weather", "mode", name]);
      expect(drawn({ To: name, Subject: name })).toEqual([name, name]);
    }
    // The level's words are the level's alone, and a switch has only its two.
    expect(drawn({ Setting: "Weather", ID: "opensky:app.weather", To: "automatic" })).toEqual(["Weather", "opensky:app.weather", "automatic"]);
    expect(drawn({ Plugin: "maple/weather", Setting: "Memory", Now: "Off", To: "On" })).toEqual(["maple/weather", "Memory", "Off", "On"]);
    expect(drawn({ "Wanted by": "The routine Morning" })).toEqual(["ルーチン「Morning」"]);
    for (const name of ["Morning", "Stop", "Agent", "Search files"]) expect(drawn({ "Wanted by": name })).toEqual([name]);
    expect(drawn({ Setting: "Memory", Now: "Off", To: "automatic" })).toEqual(["Memory", "オフ", "automatic"]);
  });

  test(`${app}: a plugin's question, a server's and a tool's name stay in their own words; the engine's own question is Japanese`, () => {
    const what = (kind: string, text: string): string => pages.fieldPage({ ...page, kind, field: "what", value: { type: "text", text } });
    for (const kind of ["confirm", "elicitation", "tool", "agent-permission"]) for (const words of ["Agent", "Delete its cloud environments?", "Use dark colours?"]) expect(what(kind, words)).toContain(`>${words}<`);
    expect(pages.fieldPage({ ...page, kind: "confirm", field: "title", value: { type: "text", text: "Use dark colours?" } })).toContain("Use dark colours?");
    expect(what("change", "A connector asks you to go on in your browser.")).toContain("コネクタが、ブラウザで続けるよう求めています。");
  });

  test(`${app}: a tool call's question is Japanese, with who asks, the file and the place as they are`, () => {
    const ask = (s: Record<string, unknown>, language = "ja"): string => pages.askHtml({ who: "Fern", shortened: false, ...s } as never, language).replace(/<[^>]+>/g, "").trim();
    expect(ask({ verb: "edit", target: "~/story.md" })).toBe("Fernが確認を求めています：~/story.mdを編集する");
    expect(ask({ verb: "write", target: "~/story.md", count: 3 })).toContain("3件のファイル、最初のファイル：~/story.md");
    expect(ask({ verb: "run a command" })).toBe("Fernが確認を求めています：コマンドを実行する");
    expect(ask({ verb: "run a command on Studio.", who: "This coding session" })).toBe("このコーディングセッションが確認を求めています：Studioでコマンドを実行する");
    expect(ask({ verb: "use forecast from weather" })).toBe("Fernが確認を求めています：weatherのforecastを使う");
    expect(ask({ verb: "x", ask: "Fern wants to click and type on notes.example" })).toBe("Fernが確認を求めています：notes.exampleでクリックと入力を行う");
    expect(ask({ verb: "edit", target: "~/story.md" }, "en")).toMatch(/Fern (wants )?to edit ~\/story\.md/);
  });

  test(`${app}: an answer that didn't go through, a cut preview and the boxes to tick are said in Japanese`, () => {
    const whole = pages.ownCardPage({ ...page, origin: "bot", issuedAt: 0, expiresAt: null, computer: null, fields, options: answers });
    expect(whole).toContain("確認できませんでした。もう一度お試しください。");
    for (const [n, hidden] of [["1行", 1], ["12行", 12]] as const) {
      expect(pages.previewHtml({ who: "Fern", verb: "run a command", shortened: true, preview: { kind: "lines", lines: ["ls"], hidden, mono: true } } as never, "ja")).toContain(`ほか${n}`);
    }
    expect(pages.previewHtml({ who: "Fern", verb: "x", shortened: false, preview: { kind: "rows", rows: [], hidden: 3 } } as never)).toContain("… 3 more fields");
    const kids = pages.kidsHtml({ drawn: true, cut: true, children: [{ id: "a", line: "Calendar", checked: true }] }, "ja");
    expect(kids).toContain("選択した項目だけを承認します");
    expect(kids).toContain("1件をすべて表示");
    expect(kids).toContain("Calendar");
  });
}

test("the pairing words and the password's field are asked for in Japanese, with the device's own name", () => {
  const word = (t: string) => cardWord(t, "ja"), same = (t: string) => t;
  const pair = pairWordsHtml({ words: ["one", "two", "three", "four"], device: { name: "Studio", kind: "Mac" }, escape: same, esc: same, word });
  expect(pair.replace(/<[^>]+>/g, "")).toContain("この4つの単語は「Studio」に表示されているものと同じですか？");
  expect(pairWordsHtml({ words: ["one", "two", "three", "four"], device: { name: "Studio", kind: "Mac" }, escape: same, esc: same }).replace(/<[^>]+>/g, "")).toContain("Do these four words match the ones on Studio?");
  expect(unlockEntryHtml({ computer: "Studio", kept: true }, { escape: same, esc: same, word }).replace(/<[^>]+>/g, "")).toMatch(/Studioのパスワード\s*「常に許可」ならパスワードは不要です。Studioに保存済みです。/);
  expect(unlockEntryHtml({ computer: "Studio", kept: false }, { escape: same, esc: same }).replace(/<[^>]+>/g, "").trim()).toBe("Password for Studio");
  for (const [said, japanese] of [
    ["Always allow counts for Fern on Studio.", "「常に許可」はStudioでのFernだけに適用されます。"], ["Always allow counts for this session on Studio.", "「常に許可」はStudioでのこのセッションだけに適用されます。"],
    ["Always allow counts for all bots and agents on Studio.", "「常に許可」はStudioでのすべてのボットとエージェントに適用されます。"], ["That isn't Studio's password. Nothing was typed.", "Studioのパスワードではありません。何も入力していません。"],
    ["The password kept on Studio is no longer right. Nothing was typed. Enter it again.", "Studioに保存したパスワードは正しくなくなりました。何も入力していません。もう一度入力してください。"], ["Studio stayed locked. Unlock it yourself.", "Studioはロックされたままです。ご自身でロックを解除してください。"],
  ]) expect(cardSentence(said!, "ja")).toBe(japanese!);
  expect(cardWord("Unlock once", "ja")).toBe("今回だけ解除");
  // What the card about a question of macOS says once it was answered, or given for always.
  for (const [said, japanese] of [
    ["Fern may answer macOS on Studio from now on. Choose the answer to this question yourself.", "今後はFernがStudioでmacOSの質問に答えます。今回の質問にはご自身で答えてください。"],
    ["macOS wants this pressed at the Mac itself. The question is still on Studio's screen.", "この質問にはMac本体で答える必要があります。質問はStudioの画面に表示されたままです。"],
    ["macOS's question on Studio changed in the meantime.", "StudioでのmacOSの質問は、その間に変わりました。"], ["macOS's question on Studio is no longer open.", "StudioでのmacOSの質問はもう表示されていません。"],
    ["Something lies over macOS's question on Studio.", "StudioでmacOSの質問に別のものが重なっています。"], ["Studio is locked, with macOS's question behind the lock.", "Studioはロックされていて、macOSの質問はその後ろにあります。"],
    ["MOSS can't tell whether the answer was pressed on Studio.", "Studioで答えが押されたかどうか、MOSSには分かりません。"], ["Nothing was pressed", "何も押していません"], ["Press it at the Mac", "Mac本体で押してください"], ["Look at the Mac", "Macを確認してください"],
  ]) expect(cardSentence(said!, "ja")).toBe(japanese!);
});

test("the sentence of a card with names in it is Japanese for every kind of act, with who asks, what for and where; only the names stay", () => {
  const rest = (t: string): string => t.replace(/Fern|Studio|MOSS Code|MOSS|Fish Audio|notes\.example|add|Appearance|Dark|OpenCode/g, "").replace(/[^A-Za-z]/g, "");
  const said = (say: { title?: string; line?: string; ask?: string; always?: string }): string[] => [say.title, say.line, say.ask, say.always].filter((t) => t !== undefined).map((t) => cardSentence(t!, "ja"));
  const effects = ["read", "search", "think", "fetch", "edit", "move", "delete", "execute", "screen", "purchase", "other"] as const;
  const options = [{ id: "always", kind: "approve", label: "Always allow", remember: "always" }] as never;
  const drawn: string[] = [];
  for (const effect of effects) for (const paths of [["/a"], ["/a", "/b"]]) for (const computers of [[], ["Studio"]]) for (const who of [{ bot: "fern", name: "Fern" }, { session: "s1" }, { session: "s1", words: { asker: "agent" as const } }]) {
    drawn.push(...said(cardSay({ card: { kind: "tool", fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "ls" } } as never, options }, effect, computers, paths, rule: { kind: "command", target: "ls" }, ...who })));
  }
  for (const does of ["delete Fern for good. It can't be undone", "add Fern to your devices. Compare the four words first", "change Appearance to Dark", "connect Fish Audio, so all your bots and sessions can use its tools"]) {
    drawn.push(...said(cardSay({ card: { kind: "change", fields: {} as never, options: [] }, effect: "other", computers: [], bot: "fern", name: "Fern", words: { title: "Use Fish Audio?", does } })));
  }
  for (const rule of [{ kind: "file", target: "/Fern" }, { kind: "plugin-tool", target: "mcp__Fern__add" }, { kind: "plugin-tool", target: "mcp__browser__Browser(notes.example)" }, { kind: "tool", target: "Fern" }, { kind: "request", target: "x" }]) for (const computers of [[], ["Studio"]]) {
    drawn.push(...said(cardSay({ card: { kind: "tool", fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "ls" } } as never, options }, effect: "execute", computers, rule, bot: "fern", name: "Fern" })));
  }
  expect([...new Set(drawn.filter((t) => rest(t) !== ""))]).toEqual([]);
  expect(cardSentence("Fern wants to delete Studio for good. It can't be undone.", "ja")).toBe("Fernが確認を求めています：Studioを完全に削除する。元に戻せません。");
  expect(cardSentence("Fern wants to turn this plugin on.", "ja")).toBe("Fernが確認を求めています：このプラグインをオンにしますか？");
});

test("what stands for a name or a value in a sentence is never changed, and a sentence that can be read in two ways stays in English", () => {
  for (const name of ["Ask", "On", "Use the screen?", "Run a command", "Delete"]) expect(cardSentence(`Fern wants to change Fern: name to ${name}.`, "ja")).toBe(`Fernが確認を求めています：「Fern: name」を「${name}」に変更する。`);
  expect(cardSentence("Fern wants to change Key to open to F2.", "ja")).toBe("Fernが確認を求めています：change Key to open to F2。");
  // A bot is called what the person called it, in the place of who asks too.
  for (const name of ["Stop", "Agent", "Plugin", "Ask", "Search files", "Use the screen", "Delete"]) {
    const say = cardSay({ card: { kind: "tool", fields: { command: { type: "code", code: "ls" } } as never, options: [{ id: "always", kind: "approve", label: "Always allow", remember: "always" }] as never }, effect: "execute", computers: [], rule: { kind: "command", target: "ls" }, bot: "b", name });
    expect(cardSentence(say.line!, "ja")).toBe(`${name}が確認を求めています：このコマンドを実行する。`);
    expect(cardSentence(say.ask, "ja")).toStartWith(`${name}が確認を求めています：`);
    expect(cardSentence(say.always!, "ja")).toStartWith(`常に許可（${name}）：`);
    for (const pages of [moss, code]) expect(pages.askHtml({ who: name, verb: "run a command", note: "Use the screen?", shortened: false } as never, "ja").replace(/<[^>]+>/g, "")).toBe(`${name}が確認を求めています：コマンドを実行する Use the screen?`);
  }
  // Whoever asks is said first, then what for: the words for who asks never take the whole sentence.
  for (const [who, said] of [["The routine Morning", "ルーチン「Morning」"], ["The bot Fern", "ボット「Fern」"], ["Fern's agent", "Fernのエージェント"], ["Fern, at the task Post,", "Fern（タスク：Post）"], ["A session of yours", "あなたのセッション"]] as const)
    expect(cardSentence(`${who} wants to raise the approval level.`, "ja")).toStartWith(`${said}が確認を求めています：承認レベルを引き上げ`);
  // The engine's own titles say more than a name, and a thing without a name it can say has the engine's words for it.
  for (const [english, japanese] of [
    ["Start Codex without a sandbox?", "サンドボックスなしでCodexを開始しますか？"], ["Start Codex, a version MOSS hasn't tested?", "MOSSで動作を確認していないバージョンのCodexを開始しますか？"], ["Start an untested Codex?", "動作を確認していないCodexを開始しますか？"],
    ["Connect Safari to MOSS?", "SafariをMOSSに接続しますか？"], ["Fern wants to use add note from notes on Studio.", "Fernが確認を求めています：Studioでnotesのadd noteを使う。"],
    ["Fern wants to add this device to your devices again.", "Fernが確認を求めています：このデバイスをもう一度デバイスに追加する。"], ["Fern wants to start Codex with Claude Opus, with your Anthropic key.", "Fernが確認を求めています：Claude OpusとあなたのAnthropicのキーでCodexを開始する。"],
    ["Fern wants to turn on Weather, which adds tools, skills and floating windows.", "Fernが確認を求めています：Weatherをオンにする（追加されるもの：ツール、スキル、フローティングウィンドウ）"],
    ["Fern wants to change Fern: name to this device.", "Fernが確認を求めています：「Fern: name」を「this device」に変更する。"],
  ] as const) expect(cardSentence(english, "ja")).toBe(japanese);
  expect(cardSentence("Fern wants it to tidy the notes. It runs with Claude Opus, with your Anthropic key.", "ja", true)).toBe("Fernがエージェントに頼もうとしています：tidy the notes。Claude OpusとあなたのAnthropicのキーで実行します。");
  // What the asker wrote of its own call.
  expect(cardSentence("Fern wants to use the big brush.", "ja", true)).toBe("Fernが確認を求めています：use the big brush。");
  expect(cardSentence("use the big brush", "ja")).toBe("use the big brush");
});

test("everything a plugin can add has its Japanese on the card that turns it on", () => {
  expect(Object.values(ADDS).filter((t) => /[a-z]{3}/.test(cardSentence(`This will turn on Weather, which adds ${t}.`, "ja").replace(/Weather|MOSS/g, "")))).toEqual([]);
});

test("the settings a card knows as on or off are the engine's own switches, no more and no fewer", () => {
  const path = "packages/core/src/settings-list/entries.ts", file = ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true), titles: string[] = [], kinds = new Map<string, Set<string>>();
  const visit = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) {
      const of = (name: string): string | undefined => n.properties.flatMap((p) => (ts.isPropertyAssignment(p) && p.name.getText(file) === name ? [p.initializer.getText(file)] : []))[0];
      const kind = of("kind"), title = of("title");
      if (kind !== undefined && title !== undefined && /^["`]/.test(title)) {
        const words = title.slice(1, -1).replace(/^\$\{name\}/, "Fern");
        kinds.set(words, (kinds.get(words) ?? new Set()).add(kind));
        if (kind === '"toggle"') titles.push(words);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  // A browser's switch has the browser's name in it and stays in English on a card.
  const known = titles.filter((t) => !t.startsWith("Connect ${"));
  expect(known.filter((t) => !SWITCHES.has(t) && !BOT_SWITCHES.test(t))).toEqual([]);
  expect([...SWITCHES].filter((t) => !known.includes(t))).toEqual([]);
  expect([...kinds].filter(([t, of]) => (SWITCHES.has(t) || BOT_SWITCHES.test(t)) && ['"text"', '"choice"', '"number"', '"secret"'].some((k) => of.has(k)))).toEqual([]);
});

test("every question of the settings tool reads in Japanese after who asks", () => {
  const asks = Object.values(ACTION_ASKS).flatMap((a) => (typeof a === "string" && a.endsWith("?") ? [a] : []));
  expect(asks.length).toBeGreaterThan(20);
  const line = (title: string): string => cardSentence(`Fern wants to ${changeSaid(title).words.does}.`, "ja");
  expect(asks.filter((a) => /[a-z]{3}/.test(line(a).replace(/Fern|moss|MOSS/g, ""))).map((a) => `${a} ${line(a)}`)).toEqual([]);
});
