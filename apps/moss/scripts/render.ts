import { triggerForm } from "../../../packages/core/src/routines/trigger-form";
import { connectorAnswer } from "../../../packages/plugin-sdk/src/ui/tool-groups/sample";
import { replyExamples, replyFence } from "../../desktop/scripts/reply-examples";
// The renders for the owner's approval: MOSS's window drawn offscreen against the fake engine, scene by scene (a
// conversation with an attachment and a card, the side panel with a live picture and routines, the strip with another
// bot's card, the Plugins page, Settings), light and dark, at a usual and a narrow size, as PNGs.
//
//   bun run scripts/render.ts <out dir> [--2x]     (--2x: twice the pixels, for sharp pictures; the default is unchanged)
//
// Headless and silent: a test build of MOSS in a background-only Electron (MOSS_UI_LOCAL_ELECTRON on macOS, made by
// scripts/background-electron.ts), its window offscreen and never shown, a temp home and user data.
import { ANSWERS as TABLES, backends, CODES, SESSIONS, sessions } from "./bot-tables";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { usedUpText } from "../../../packages/core/src/allowance-wait";
import { planNearlyUsedWords } from "../../../packages/core/src/bots/own-work";
import { WAITING_TEXT } from "../../../packages/core/src/local-model/offline";
import { cardSay } from "../../../packages/core/src/approvals/card-words";
import { priceLine, sendsLine, WHAT_IT_COSTS } from "../../../packages/core/src/runtime-sdk/turn-loop/plugin-extras";
import { failureWords } from "../../../packages/core/src/projector/failure-words";
import { STATUS_WORDS } from "@waifucave/moss-protocol/status-line";
import { startFakeEngine } from "../test/fake-engine/engine";
import { sampleStarts } from "../test/fake-engine/routine-starts";
import { README_QUESTION, sealedCard } from "../test/fake-engine/fixtures";
import { pagePng } from "../test/picture";
import { BLOCK } from "../src/window/conversation/rowBlocks";
import { PAIR_SCAN_FILE, ACCOUNT_SIGNED_OUT_FILE, CARD_SET_FILE, CARD_SETS, type CardSet, COMPUTER_FILE, LEASE_FILE, LOCAL_FAILURES, LOCAL_FILES, LOCAL_FILES_FILE, type LocalFailure, LONG_MODELS_FILE, REPLIES_FILE, TALK_FILE, type TalkScene, TURN_FILE } from "../src/main/render-marker";

// The long conversation's words (the long-scrolled scene): a person and a bot planning a week's meals.
const ASKS = ["What's in the fridge that should go first?", "Can you make Tuesday vegetarian?", "Add a quick lunch for Wednesday.", "How much is that for the week?", "Swap the fish for something cheaper.", "Put it all in a shopping list."];
const ANSWERS = ["The spinach and the leftover rice. I'd start Monday with a stir-fry that uses both.", "Done: a lentil curry on Tuesday, and the leftovers make Wednesday's lunch too.", "A chickpea wrap takes ten minutes and uses what's already open.", "About $64 with the pantry staples you already have.", "Chicken thighs instead: the same protein for about $9 less.", "The list is ready, grouped by shop aisle, with quantities for two."];
const longText = (i: number): string => (i % 2 === 0 ? ASKS : ANSWERS)[Math.floor(i / 2) % 6]!;
const PLAN_WORDS = planNearlyUsedWords({ usedPercent: 95, plan: "Claude", resetsAt: Date.UTC(2027, 0, 1, 18), timeZone: "UTC" });
const out = process.argv.slice(2).find((a) => !a.startsWith("--"));
const twice = process.env.MOSS_RENDER_SCENES?.startsWith("private-entry") === true || process.argv.includes("--2x") || ["paste-picture", "photo-row", "page-watch-before", "page-watch-after", "warnings-dismiss", "file-source"].includes(process.env.MOSS_RENDER_SCENES ?? "") || process.env.MOSS_RENDER_SCENES?.startsWith("site-") === true || process.env.MOSS_RENDER_SCENES?.startsWith("file-views") === true || process.env.MOSS_RENDER_SCENES?.startsWith("desktop-bar") === true || process.env.MOSS_RENDER_SCENES?.startsWith("triggers") === true;
if (out === undefined || out === "") {
  console.error("usage: bun run scripts/render.ts <out dir>");
  process.exit(2);
}
const root = join(import.meta.dir, "..");
const local = process.env.MOSS_UI_LOCAL_ELECTRON;
const electron = local !== undefined && local !== "" ? local : (createRequire(join(root, "package.json"))("electron") as string);
if (process.platform === "darwin") {
  const plist = join(dirname(dirname(electron)), "Info.plist");
  const v = spawnSync("plutil", ["-extract", "LSBackgroundOnly", "raw", plist], { encoding: "utf8" });
  if (v.status !== 0 || v.stdout.trim() !== "true") {
    console.error("render: MOSS_UI_LOCAL_ELECTRON must name a background-only Electron (scripts/background-electron.ts)");
    process.exit(2);
  }
}
const built = spawnSync(process.execPath, ["run", "scripts/build.ts", "--test-build"], { cwd: root, encoding: "utf8" });
if (built.status !== 0) {
  console.error(built.stderr);
  process.exit(1);
}
// The day uses the same headless test build and pictures job, with a source engine on its own home.
if (process.env.MOSS_RENDER_SCENES === "real-day") {
  const { realDay } = await import("../test/real-day");
  await realDay(root, electron, resolve(out));
  process.exit(0);
}
const home = mkdtempSync(join(tmpdir(), "mr-"));
let pid: number | undefined;
// MOSS_RENDER_SCENES=readme-: the README's pictures, in a world of their own (natural words, the catalog's models, one card).
const basic = process.env.MOSS_RENDER_SCENES === "bot-blocks";
const japanese = process.env.MOSS_RENDER_SCENES === "language-3";
const connectorPage = japanese || process.env.MOSS_RENDER_SCENES === "bot-page";
const visual = process.env.MOSS_RENDER_SCENES === "openui-transcript";
const tables = process.env.MOSS_RENDER_SCENES === "bot-tables";
const screens = tables || process.env.MOSS_RENDER_SCENES?.startsWith("environment-screen") === true;
const sentFiles = process.env.MOSS_RENDER_SCENES === "bot-files";
const neutral = process.env.MOSS_RENDER_SCENES === "face-ink";
const meals = [
  "Can you plan three quick dinners for two? I have about $40 for groceries.",
  [
    "You can make all three in under 30 minutes. I’d use the fresh herbs twice and save the curry for Friday.",
    "",
    "```openui-lang",
    'root = Card([title, amounts, meals, buttons])',
    'title = CardHeader("Three weeknight dinners", "Two servings each")',
    'amounts = Stack([Stat("Groceries", "$34"), Stat("Left over", "$6")], "row")',
    'meals = Table(["Day", "Dinner", "Time"], [["Wed", "Lemon basil pasta", "20 min"], ["Thu", "Tomato and basil flatbreads", "15 min"], ["Fri", "Coconut chickpea curry", "25 min"]])',
    'buttons = Buttons([Button("Make a shopping list", null, "primary"), Button("Swap a meal")])',
    "```",
  ].join("\n"),
];
// MOSS_RENDER_SCENES=site-: the website's pictures: MOSS's window, its card, the Plugins page, and the setup guide with the providers MOSS really has and Anthropic added.
// MOSS_RENDER_SCENES=cloud-: MOSS Cloud in the same guide, in Settings, and in a chat once the day is used up.
const cloud = (process.env.MOSS_RENDER_SCENES ?? "").startsWith("cloud-");
const site = cloud || (process.env.MOSS_RENDER_SCENES ?? "").startsWith("site-");
// MOSS_RENDER_SCENES=told-lines (or -ja): the line under the search for a conversation that couldn't be read, a key's rows, and the library's size.
const toldLines = (process.env.MOSS_RENDER_SCENES ?? "").startsWith("told-lines");
const readme = site || (process.env.MOSS_RENDER_SCENES ?? "").startsWith("readme-");
const guidePlugins = !site ? [] : readdirSync(join(import.meta.dir, "../../../plugins/moss/plugins")).filter((d) => d.startsWith("model-") && (cloud || d !== "model-moss-cloud")).map((d) => {
  const m = JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins", d, "moss.json"), "utf8")) as { name: string; contributes: { models: { name?: string; provider: string; auth?: { method: string; handler?: string; help?: string }[] }[] } };
  const e = m.contributes.models[0]!;
  return { id: `moss/${d}`, name: e.name ?? m.name, provider: e.provider, auth: (e.auth ?? []).filter((a) => a.handler !== "savedKey").map((a) => a.method), ...(e.auth?.[0]?.method === "core" && e.auth[0].help !== undefined ? { help: e.auth[0].help } : {}) };
});
// Draw the same routine with the old public fields and the current manifest's signed-in option.
const watchScene = process.env.MOSS_RENDER_SCENES;
const watchExample = watchScene === "page-watch-before" || watchScene === "page-watch-after" ? (() => {
  const before = watchScene === "page-watch-before";
  const page = JSON.parse(readFileSync(join(root, "../../plugins/moss/plugins/trigger-page/moss.json"), "utf8")).contributes.triggers[0];
  if (before) delete page.fields.properties.browser;
  return {
    routineTriggers: { "juniper-prices": triggerForm(page, { url: "https://example.com/flights", part: "Lisbon", every: "30m", ...(!before && { browser: "bot" }) }) },
    helperTitle: before ? "Helpers across bot sessions" : "Helpers across sessions",
  };
})() : undefined;
// A routine's form with all that can start one: Slack and a page here, Google and the calendar not connected yet, and one routine that waits in Slack.
const starts = process.env.MOSS_RENDER_SCENES?.startsWith("triggers") === true ? {
  routineStarts: { computer: "Studio", starts: sampleStarts("google", "mac-calendar") },
  routineTriggers: { "juniper-prices": { ...sampleStarts().find((s) => s.type === "slack")!, fields: { in: "U0ANNA00001", words: "invoice" }, names: { in: "Anna Example" }, note: "Slack tells MOSS at once when a message comes." } },
  ...(process.env.MOSS_RENDER_SCENES === "triggers-ja" ? { language: "ja" } : {}),
} : undefined;
/** MOSS_RENDER_SCENES=words-ja: what the engine says itself, in a Japanese window: Settings, a settings card and the bell. */
const privateCard = process.env.MOSS_RENDER_SCENES?.startsWith("private-entry") === true;
const wordsJa = process.env.MOSS_RENDER_SCENES === "words-ja";
/** MOSS_RENDER_SCENES=picture-card, or picture-card-ja: a bot asks to make a picture that costs money, its price being asked for, and the picture it made. */
const pictureCard = process.env.MOSS_RENDER_SCENES?.startsWith("picture-card") === true;
const strip = process.env.MOSS_RENDER_SCENES?.startsWith("sidebar") === true;
const engine = strip ? await startFakeEngine({ home, world: "strip", noCards: true, leaseWhileFile: join(resolve(out), LEASE_FILE), peerPid: () => pid }) : site
  ? await startFakeEngine({ home, world: "readme", noCards: true, peerPid: () => pid, ...(process.env.MOSS_RENDER_SCENES === "cloud-ja" ? { language: "ja" } : {}), guide: cloud ? { plugins: guidePlugins, added: "", model: "moss-cloud/claude-haiku-5-5", effort: "high" } : { plugins: guidePlugins, added: "anthropic", model: "anthropic/claude-opus-5-6", effort: "medium" } })
  : readme
  ? await startFakeEngine({ home, world: "readme", signedOutWhileFile: join(resolve(out), ACCOUNT_SIGNED_OUT_FILE), leaseWhileFile: join(resolve(out), LEASE_FILE), peerPid: () => pid,
    // Maple reads the grocery list. The spoken status includes the file name.
    running: { maple: { name: "Read", argsJson: JSON.stringify({ file_path: "/Users/sam/Documents/Groceries.xlsx" }) } } })
  : await startFakeEngine({ home, ...watchExample, ...starts, signedOutWhileFile: join(resolve(out), ACCOUNT_SIGNED_OUT_FILE), leaseWhileFile: join(resolve(out), LEASE_FILE), computerWhileFile: join(resolve(out), COMPUTER_FILE), longModelsWhileFile: join(resolve(out), LONG_MODELS_FILE), ...(japanese || wordsJa || ["update-words-ja", "browser-settings-ja", "told-lines-ja", "warnings-ja", "picture-card-ja", "local-files-ja", "private-entry-ja", "macos-ja"].includes(process.env.MOSS_RENDER_SCENES ?? "") ? { language: "ja" } : {}), ...(toldLines ? { unread: ["juniper"], librarySpace: { on: "Studio", bytes: 1_240_000_000, files: 412, waiting: [{ computer: "Laptop", files: 2, bytes: 48_000_000 }] } } : {}), privateCard, noCards: privateCard || pictureCard || toldLines || !!watchExample || !!starts || japanese || basic || visual || neutral || screens || (process.env.MOSS_RENDER_SCENES ?? "").startsWith("question-") || (process.env.MOSS_RENDER_SCENES ?? "").startsWith("pair-"), ...((process.env.MOSS_RENDER_SCENES ?? "").startsWith("pair-") ? { pairCard: true, pairScanWhileFile: join(resolve(out), PAIR_SCAN_FILE) } : {}), ...((process.env.MOSS_RENDER_SCENES ?? "").startsWith("polish-") ? { names: { onyx: "Onyx, who keeps the weekend errands and the paperwork" } } : {}), ...(screens ? { screenPicture: readFileSync(join(import.meta.dir, "../../../services/site/public/pictures/moss-code-canvas-dark.png")) } : {}), ...((process.env.MOSS_RENDER_SCENES ?? "").startsWith("connector") ? { connector: { ...connectorAnswer({ set: true }), plugins: [...connectorAnswer({ set: true }).plugins, ...connectorAnswer({ pluginId: "mcp-billing", title: "Billing", server: "billing", unmarked: true }).plugins] } } : {}), picturePng: await pagePng(), frameMs: 400, peerPid: () => pid, longTalk: visual ? { bot: "maple", messages: 2, text: i => meals[i]! } : process.env.MOSS_RENDER_SCENES?.startsWith("menu-bar") ? { bot: "fern", messages: 0 } : { bot: "maple", messages: 60, text: longText },
  ...((process.env.MOSS_RENDER_SCENES ?? "").startsWith("warnings") ? { notices: ([
    ["waiting_for_internet", "No internet", "What you write is sent when the connection is back.", 60000],
    ["waiting_for_allowance", "MOSS Cloud is used up for today", "Your messages wait until tomorrow at 01:00, or go on now with another model: the local model, an API key or a sign-in, in Settings.", 200000],
    ["plan", PLAN_WORDS.title, PLAN_WORDS.said, 400000],
    ["local_model", "The local model answers", "No internet: Gemma answers on this environment. Your own model is back when the connection is.", 580000],
    ["model_ended", "Claude Opus 5 has ended", "Claude Opus 5.6 answers from now on.", 590000],
  ] as const).map(([warning, text, said, ago]) => ({ id: `n-${warning}`, kind: `warning.${warning}`, warning, text, said, first: Date.now() - ago, at: Date.now() - ago, count: 1, seen: false })) } : {}),
  ...(process.env.MOSS_RENDER_SCENES === "notices" ? { notices: [
    { id: "n-1", kind: "two-relays", text: "Two relays are on, so MOSS keeps no mail for your environments that are off. Turn one off.", first: Date.now() - 600_000, at: Date.now() - 600_000, count: 1, seen: false },
  ] } : {}),
  // Two more working faces, reading a file and a site.
  running: pictureCard ? { cobalt: { name: "mcp__moss__GenerateImage", argsJson: JSON.stringify({ prompt: "A red boat at dawn" }), step: STATUS_WORDS.pricing } } : privateCard || basic || visual || neutral ? {} : {
    juniper: { name: "mcp__moss__Browser", argsJson: "{}" },
    brook: { name: "Read", argsJson: JSON.stringify({ file_path: "/Users/someone/Documents/Budget 2026.xlsx" }) },
    ...(process.env.MOSS_RENDER_SCENES === "question" ? {} : { ada: { name: "WebFetch", argsJson: JSON.stringify({ url: "https://www.example.com/lisbon?q=private" }) } }),
  },
});
// Show an already saved look. A scripted click in an offscreen render cannot authorise an edit.
if (toldLines) engine.setAuthOrigin({ from: { computer: "Laptop", at: Date.now() - 5 * 60_000 }, renewsOn: { computer: "Laptop", self: false, waiting: "off", id: "signin-1" } });
if (visual) {
  await engine.bots.edit("maple", { face: { shape: "tile", color: "coral", eyes: "round" } });
  engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: "idle", name: "Maple", since: Date.now() });
}
if (process.env.MOSS_RENDER_SCENES === "face-capsule") {
  await engine.bots.edit("juniper", { face: { shape: "ball", color: "gold", eyes: "capsule" } });
}
// A scene with its own set of waiting cards writes the marker (test-runs.ts); the engine raises and resolves cards to match.
let cardSet: CardSet = "default";
let offlineSaid = false;
let usedUpSaid = false;
let turnMarker = "";
/** Cobalt's conversation as it was before a scene showed replies in it. */
let cobaltBefore: ReturnType<typeof engine.talkOf> | undefined;
/** The same for Juniper's, while a scene has one of its own, and the question she waits on in it. */
let juniperBefore: ReturnType<typeof engine.talkOf> | undefined;
let talkMarker = "";
let asked: { callId: string; heard: boolean } | undefined;
let leaseMarker = "";
let localFilesMarker = "";
const cardSetWatch = setInterval(() => {
  if (process.env.MOSS_RENDER_SCENES === "pair-one") {
    const file = join(resolve(out), PAIR_SCAN_FILE);
    let stage = "";
    try { stage = readFileSync(file, "utf8"); } catch { /* No transition requested. */ }
    if (stage === "words" || stage === "done") {
      rmSync(file, { force: true });
      engine.previewPair(stage);
    }
  }
  const replies = existsSync(join(resolve(out), REPLIES_FILE));
  if (replies && cobaltBefore === undefined) { cobaltBefore = engine.talkOf("cobalt"); if (readFileSync(join(resolve(out), REPLIES_FILE), "utf8") === "report") showReport(); else showReplies(); }
  else if (!replies && cobaltBefore !== undefined) { engine.setTalk("cobalt", cobaltBefore); cobaltBefore = undefined; }
  let talkNow = "";
  try { talkNow = readFileSync(join(resolve(out), TALK_FILE), "utf8"); } catch { /* as she stood */ }
  if (talkNow !== talkMarker) {
    talkMarker = talkNow;
    juniperBefore ??= engine.talkOf("juniper");
    if (talkNow === "") { engine.setTalk("juniper", juniperBefore); juniperIs("working"); } else showTalk(talkNow.split(" ")[0] as TalkScene);
  }
  if (asked !== undefined && !asked.heard && engine.talkOf("juniper").some((e) => e.type === "question_resolved" && e.callId === asked!.callId)) {
    asked.heard = true;
    const callId = asked.callId;
    juniperIs("thinking");
    setTimeout(() => {
      if (asked?.callId !== callId) return;
      // (As the engine does: her answer, and then that she is done.)
      engine.say("juniper", { type: "assistant_message", text: "Good, I'll book it that way." });
      juniperIs("idle");
    }, 2_500);
  }
  // Who runs the bots moved: the window hears it from the engine, as it does for a person.
  let leaseNow = "";
  try { leaseNow = readFileSync(join(resolve(out), LEASE_FILE), "utf8"); } catch { /* held here */ }
  if (leaseNow !== leaseMarker) { leaseMarker = leaseNow; engine.leaseFileChanged(); }
  let localFilesNow = "";
  try { localFilesNow = readFileSync(join(resolve(out), LOCAL_FILES_FILE), "utf8"); } catch { /* as they stood */ }
  const localFiles = LOCAL_FILES.find((x) => x === localFilesNow);
  if (localFiles !== undefined && localFilesNow !== localFilesMarker) { localFilesMarker = localFilesNow; engine.localFiles(localFiles); }
  let marker = "";
  try { marker = readFileSync(join(resolve(out), TURN_FILE), "utf8"); } catch { /* no turn scene yet */ }
  if (marker && marker !== turnMarker) {
    turnMarker = marker;
    const turn = marker.split(" ")[0];
    if (turn === "answer") engine.say("maple", { type: "assistant_message", text: "The updated list comes to $55. I grouped it by aisle." });
    engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: turn === "end" ? "idle" : turn === "answer" ? "done" : "thinking", name: "Maple", since: Date.now() });
  }
  let want = "default";
  try { want = readFileSync(join(resolve(out), CARD_SET_FILE), "utf8").trim() || "default"; } catch { /* none written: the default */ }
  const set = CARD_SETS.find((x) => x === want);
  if (set !== undefined && set !== cardSet) {
    cardSet = set;
    engine.setCardSet(set);
    if (set === "retention") engine.say("juniper", { type: "user_message", text: "Is seat 14A by the window?", disposition: "queued", clientMessageId: "retention-1" });
    if (set === "cloud-on" && !usedUpSaid) {
      usedUpSaid = true;
      const at = Date.now();
      engine.say("juniper", { type: "user_message", text: "Is seat 14A by the window?", disposition: "queued", clientMessageId: "cloud-1" });
      engine.say("juniper", { type: "continuity_warning", warning: "waiting_for_allowance", text: usedUpText({ name: "MOSS Cloud", now: at, until: Math.ceil(at / 86_400_000) * 86_400_000, local: true }) });
    }
    if (set === "answered") engine.say("juniper", { type: "assistant_message", text: "It is: 14A is by the window." });
    if (set === "warnings") {
      const warn = (warning: string, text: string) => engine.say("juniper", { type: "continuity_warning", warning, text });
      engine.say("juniper", { type: "user_message", text: "Is seat 14A by the window?", clientMessageId: "warnings-1" });
      warn("model_ended", "Claude Opus 5 has ended. Claude Opus 5.6 answers from now on.");
      warn("local_model", "No internet: answered by Gemma on this environment. Your own model is back when the connection is.");
      engine.say("juniper", { type: "note", from: { kind: "core" }, label: "Paused by itself", text: PLAN_WORDS.text });
      warn("waiting_for_allowance", usedUpText({ name: "MOSS Cloud", now: Date.now(), until: Math.ceil(Date.now() / 86_400_000) * 86_400_000, local: true }));
      warn("waiting_for_internet", WAITING_TEXT);
    }
    const failed = (Object.keys(LOCAL_FAILURES) as LocalFailure[]).find((why) => set === `fails-${why}`);
    if (failed !== undefined) {
      engine.say("juniper", { type: "user_message", text: "Is seat 14A by the window?", clientMessageId: `fails-${failed}` });
      engine.say("juniper", { type: "agent_error", code: "bad_request", message: failureWords("bad_request", LOCAL_FAILURES[failed], "local") });
      engine.say("juniper", { type: "turn_completed", stopReason: "error" });
    }
    if (set === "offline" && !offlineSaid) {
      offlineSaid = true;
      engine.say("juniper", { type: "user_message", text: "Is seat 14A by the window?", disposition: "queued", clientMessageId: "offline-1" });
      engine.say("juniper", { type: "continuity_warning", warning: "waiting_for_internet", text: WAITING_TEXT });
    }
  }
}, 100);
if (readme) {
  // MOSS sends the plan it changed (`readme-chat`).
  engine.say("moss", { type: "reply_files", files: [{ n: 1, name: "Trip plan.pdf", kind: "file", state: "ok", size: 1_240_000 }] });
  engine.files.set(1, { on: "Studio" });
  // Maple's open question: a small card, the status line still running under it.
  engine.say("maple", { type: "question_asked", callId: "call_readme_tuesday", questions: [{ question: README_QUESTION.question, header: README_QUESTION.header, multiSelect: false, options: README_QUESTION.options.map((label) => ({ label, description: "" })) }] });
} else if (privateCard) {
  engine.say("juniper", { type: "note", from: { kind: "core" }, label: "Saved secret", text: "CALENDAR_KEY" });
  engine.say("juniper", { type: "user_message", text: process.env.MOSS_RENDER_SCENES === "private-entry-ja" ? "朝のまとめに天気予報も追加して。" : "Please add the forecast to my morning summary." });
} else if (!strip) {
  engine.feed.set({ subject: { kind: "bots", id: "brook" }, state: "working", name: "Brook", tool: "Read", since: Date.now() - 20_000 });
  if (process.env.MOSS_RENDER_SCENES !== "question") engine.feed.set({ subject: { kind: "bots", id: "ada" }, state: "working", name: "Ada", tool: "WebFetch", since: Date.now() - 20_000 });
  // Kite's conversation ends with a reply in Markdown and a question she is waiting on (the question scene).
  engine.say("kite", { type: "user_message", text: "Start a Codex agent on a new project and use terra.", clientName: "MOSS" });
  engine.say("kite", { type: "assistant_message", text: "Here is what I can do for you:\n\n- **Start a coding agent for you.** You tell me what to build and where, and I start it in the background.\n- **Look things up.** I search the web and read `notes.txt` when it helps.\n\nRun it later with:\n\n```sh\nnpm test\n```\n\nSee [the docs](https://example.com/docs) for more." });
  engine.say("kite", { type: "question_asked", callId: "call_render_1", questions: [{ question: "Which model should the Codex agent use?", header: "Model", multiSelect: false, options: [{ label: "Codex's default (Recommended)", description: "Whatever Codex picks for itself." }, { label: "Use fable", description: "A Claude model." }, { label: "Use opus", description: "A Claude model." }, { label: "Hold off", description: "Do nothing yet." }] }] });
  // The card stays open while the conversation goes on past it: the person writes, she replies (with a link, so a picture shows
  // one: the text colour and an underline), the card is still above, open.
  engine.say("kite", { type: "user_message", text: "Meanwhile, can you list the folders in the project?", clientName: "MOSS" });
  engine.say("kite", { type: "assistant_message", text: "Sure. The project has three folders: `src`, `docs` and `scripts`. I'll hold the agent until you pick a model; [the model guide](https://example.com/models/what-each-of-them-is-good-at-and-what-a-week-of-work-with-it-costs) compares them." });
  // The question card's other states, one bot each (the question scenes; MOSS_RENDER_SCENES=question draws only them):
  // answered (Cobalt), withdrawn when the turn ended (Fern), a question of several lines (Onyx), an option with a long label (Ada).
  const ask = (bot: string, callId: string, questions: unknown[]) => engine.say(bot, { type: "question_asked", callId, questions });
  const opts = (...labels: string[]) => labels.map((label) => ({ label, description: "" }));
  ask("cobalt", "call_render_answered", [{ question: "Should I retry the sync with the backup drive plugged in?", header: "Backup", multiSelect: false, options: [{ label: "Yes, retry", description: "Run the sync again now." }, { label: "Not today", description: "Leave it for later." }] }]);
  engine.say("cobalt", { type: "question_resolved", callId: "call_render_answered", answers: { "Should I retry the sync with the backup drive plugged in?": "Yes, retry" }, by: "user", toBot: true });
  engine.say("cobalt", { type: "user_message", answersQuestion: "call_render_answered", text: "My answer to your question \"Should I retry the sync with the backup drive plugged in?\": chose \"Yes, retry\"", clientName: "MOSS" });
  engine.say("cobalt", { type: "assistant_message", text: "Thanks. Retrying the sync now; I'll tell you when it's done." });
  if (process.env.MOSS_RENDER_SCENES?.startsWith("pair-")) {
    engine.say("fern", { type: "user_message", text: "Can you help me pair my phone?", clientName: "MOSS" });
    engine.say("fern", { type: "assistant_message", text: "Scan the code below. Then compare the four words on both devices." });
  } else if (!process.env.MOSS_RENDER_SCENES?.startsWith("menu-bar")) {
    ask("fern", "call_render_withdrawn", [{ question: "Which folder should the summary go in?", header: "Folder", multiSelect: false, options: [{ label: "Meetings", description: "The meetings folder." }, { label: "Notes", description: "The notes folder." }] }]);
    engine.say("fern", { type: "question_resolved", callId: "call_render_withdrawn", answers: {}, by: "aborted" });
  }
  ask("onyx", "call_render_lines", [{ question: "Before I resume on Monday, three things are unclear.\n\n1. Should the weekly report still go to the whole team?\n2. Do you want the numbers in euros or dollars?\n3. Is the old archive folder still in use?\n\nWhich of these should I settle first?", header: "Resume", multiSelect: false, options: opts("The report's recipients", "The currency", "The archive folder") }]);
  // A file she sent, over her question (the scene that opens one at the top of the window).
  engine.say("ada", { type: "reply_files", files: [{ n: 1, name: "Reading list.pdf", kind: "file", state: "ok", size: 310_000 }] });
  ask("ada", "call_render_long", [{ question: "How should I update the reading list?", header: "Update", multiSelect: false, options: [{ label: "Add the three new books to the end of the list, keep the order I gave you, and mark each one with the month I should start it so that nothing is read twice or skipped", description: "A long label, to see it wrap." }, { label: "Leave it", description: "No change." }] }]);
  ask("brook", "call_render_skipped", [{ question: "Should I archive last year's photos to the backup drive?", header: "Archive", multiSelect: false, options: [{ label: "Yes, archive", description: "Move them now." }, { label: "Leave them", description: "Keep them where they are." }] }]);
  engine.say("brook", { type: "question_resolved", callId: "call_render_skipped", answers: {}, by: "user", skipped: true, toBot: true });
  engine.say("brook", { type: "user_message", answersQuestion: "call_render_skipped", text: "I skipped your question \"Should I archive last year's photos to the backup drive?\". Carry on without an answer.", clientName: "MOSS" });
  engine.say("brook", { type: "assistant_message", text: "Understood. I'll leave the photos where they are." });
  // Two cards open at once in one conversation (Juniper).
  ask("juniper", "call_render_two_a", [{ question: "Which airline should I check first?", header: "Airline", multiSelect: false, options: opts("The one with the 8:05 nonstop", "The cheapest one") }]);
  ask("juniper", "call_render_two_b", [{ question: "Is a checked bag still needed?", header: "Bag", multiSelect: false, options: opts("Yes, one bag", "No, carry-on only") }]);
}
/** A report of four short paragraphs, another message after it, a reply to it and a reaction on its second bubble: Cobalt's conversation the same way. */
function showReport(): void {
  const report = "Your site runs at the new place now. Two things didn't come along.\n\nThey are still at the old host:\nthe guestbook\nthe mailing list\n\nTo bring them over I need:\n\n- your password there\n- a yes to 12 euros a month\n\nCan you sign in there today?", yes = "Yes, tonight after eight.";
  engine.feed.set({ subject: { kind: "bots", id: "cobalt" }, state: "idle", name: "Cobalt", since: Date.now() });
  engine.setTalk("cobalt", []);
  const id = (n: number) => `m${n}-aaaaa`, say = (e: Record<string, unknown>, n: number) => engine.say("cobalt", { ...e, message: id(n) });
  say({ type: "user_message", text: "How is the move of the club's website going?", clientName: "MOSS" }, 1);
  say({ type: "assistant_message", text: report, reactions: { pieces: { "1": "\u{1F44D}" } } }, 2);
  say({ type: "assistant_message", text: "The old site stays up until Friday, so nobody notices anything." }, 3);
  say({ type: "user_message", text: yes, clientName: "MOSS", replyTo: { message: id(2), thread: id(2), said: { by: "bot", text: report }, on: { piece: "3", words: "Can you sign in there today?" } } }, 4);
  say({ type: "assistant_message", text: "Good. I'll remind you at eight.", replyTo: { message: id(4), thread: id(2), said: { by: "person", text: yes } } }, 5);
}
function juniperIs(state: "working" | "thinking" | "idle" | "asking"): void {
  engine.feed.set({ subject: { kind: "bots", id: "juniper" }, state, name: "Juniper", ...(state === "working" ? { tool: "mcp__moss__Browser" } : {}), since: Date.now() });
}
/** What a scene shows under the person's last message, and her question for them to answer (`TalkScene`). */
function showTalk(what: TalkScene): void {
  engine.setTalk("juniper", []);
  asked = undefined;
  // Enough before it that the person's message ends a block, and the question begins the next one.
  const edge = what.endsWith("-edge"), before = edge ? BLOCK - 2 : 3;
  for (let i = 0; i < before; i++) engine.say("juniper", i % 2 === (edge ? 0 : 1) ? { type: "user_message", text: longText(i), clientName: "MOSS" } : { type: "assistant_message", text: longText(i) });
  if (edge) engine.say("juniper", { type: "assistant_message", text: "Anything else for the trip?" });
  engine.say("juniper", { type: "user_message", text: "Book the hotel too, please.", clientName: "MOSS" });
  if (what === "thinks") return juniperIs("thinking");
  asked = { callId: `call_talk_${Date.now()}`, heard: false };
  const options = ["Near the station", "By the sea", "In the old town"].map((label) => ({ label, description: "" }));
  engine.say("juniper", { type: "question_asked", callId: asked.callId, questions: [{ question: what === "several" ? "Which parts of Lisbon would suit you?" : "Where should the hotel be?", header: "Hotel", multiSelect: what === "several", options }] });
  juniperIs("asking");
}
/** Replies, reactions, a corrected message and one the bot took back: Cobalt's conversation while a scene shows them. */
function showReplies(): void {
  const said = (by: "person" | "bot", text: string) => ({ by, text }), id = (n: number) => `m${n}-aaaaa`;
  const booked = "Booked: the 9:40, coach 4, seats 31 and 32.", dentist = "Your dentist can also see you on Tuesday at 11.", window = "Is one of the two by the window?", now = "Both are now: I changed them to seats 35 and 36.";
  engine.feed.set({ subject: { kind: "bots", id: "cobalt" }, state: "idle", name: "Cobalt", since: Date.now() });
  engine.setTalk("cobalt", []);
  const say = (e: Record<string, unknown>, n: number) => engine.say("cobalt", { ...e, message: id(n) });
  say({ type: "user_message", text: "Can you book the train for Friday, two seats?", clientName: "MOSS" }, 1);
  say({ type: "assistant_message", text: booked, reactions: { person: "👍" } }, 2);
  say({ type: "assistant_message", text: dentist }, 3);
  say({ type: "user_message", text: window, clientName: "MOSS", replyTo: { message: id(2), thread: id(2), said: said("bot", booked) } }, 4);
  say({ type: "assistant_message", text: now, edited: Date.now(), replyTo: { message: id(4), thread: id(2), said: said("person", window) } }, 5);
  say({ type: "user_message", text: "Tuesday works, thanks!", clientName: "MOSS", reactions: { bot: "👍" }, replyTo: { message: id(3), thread: id(3), said: said("bot", dentist) } }, 6);
  say({ type: "message_gone", by: "bot" }, 7);
  say({ type: "assistant_message", text: "It's in your calendar." }, 8);
  say({ type: "assistant_message", text: "The 9:40 leaves from platform 3, not 5.", replyTo: { message: id(5), thread: id(2), said: said("bot", now) } }, 9);
}
if (visual || neutral) {
  await engine.bots.edit("fern", { face: { shape: "tile", color: neutral ? "ink" : "mint", eyes: "round" } });
  engine.feed.set({ subject: { kind: "bots", id: "fern" }, state: "idle", name: "Fern", since: Date.now() });
  for (const { bot, phrase, program } of neutral ? [] : replyExamples) {
    await engine.bots.edit(bot, { face: { shape: "tile", color: "coral", eyes: "round" } });
    engine.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: bot[0]!.toUpperCase() + bot.slice(1), since: Date.now() });
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: phrase, clientName: "MOSS" });
    engine.say(bot, { type: "assistant_message", text: replyFence(program) });
  }
  engine.setTalk("fern", []);
  engine.say("fern", { type: "user_message", text: "Help me plan a morning walk before work.", clientName: "MOSS" });
  engine.say("fern", { type: "assistant_message", text: [
    "I can fit a loop along the river into your morning. What pace feels right?",
    "",
    "```openui-lang",
    '$pace = "easy"',
    '$minutes = 30',
    'root = Card([plan])',
    'plan = Form("Morning walk", [pace, minutes, extras], Buttons([Button("Plan my route", null, "primary"), Button("Suggest another walk")]))',
    'pace = FormControl("Pace", RadioGroup("pace", [Option("easy", "Easy"), Option("brisk", "Brisk")], $pace))',
    'minutes = FormControl("Minutes", Slider("minutes", 10, 60, 5, $minutes))',
    'extras = FormControl("Along the way", CheckBoxGroup("extras", [Option("coffee", "Coffee stop"), Option("park", "Park")]))',
    "```",
  ].join("\n") });
}
if (pictureCard) {
  const { drawnView } = await import("./drawn-view");
  const ja = process.env.MOSS_RENDER_SCENES === "picture-card-ja", name = "mcp__moss__GenerateImage";
  const asks = ja ? "夜明けの赤い船の絵を描いて。" : "Draw me a red boat at dawn.";
  const input = { prompt: "A red boat at dawn, soft light on the water", images: ["file_harbour"] };
  for (const [bot, callId] of [["maple", "call_asked"], ["cobalt", "call_pricing"], ["fern", "call_drawn"]] as const) {
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: asks, clientName: "MOSS" });
    engine.say(bot, { type: "tool_call", callId, name, argsJson: JSON.stringify(input) });
  }
  engine.feed.set({ subject: { kind: "bots", id: "cobalt" }, state: "working", name: "Cobalt", tool: name, since: Date.now() - 2_000 });
  engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: "asking", name: "Maple", since: Date.now() - 2_000 });
  engine.say("fern", { type: "tool_result", callId: "call_drawn", isError: false, display: { kind: "cost", label: "Gemini 3 Pro Image", value: "about $0.134" },
    output: "Drawn with Gemini 3 Pro Image (Google), about $0.134. No image model is chosen, so the cheapest ready one was used; another can be chosen in Settings." });
  engine.say("fern", { type: "reply_files", files: [{ n: 1, name: "red-boat-at-dawn.png", kind: "picture", state: "ok", preview: drawnView(3, 640, 480) }] });
  engine.say("fern", { type: "assistant_message", text: ja ? "できました。朝の光を少しやわらかくしています。" : "Here it is. I kept the morning light soft." });
  engine.say("fern", { type: "turn_completed", stopReason: "end_turn" });
  // The card in the engine's own words, from the engine's own code.
  const card = {
    computer: "Studio", session: "bot:maple", bot: "maple", origin: "user", issuedAt: Date.now() - 5_000, expiresAt: null, id: "card_maple_picture", kind: "tool",
    fields: {
      title: { type: "text", text: "Make a purchase" }, what: { type: "code", code: name }, detail: { type: "code", code: JSON.stringify(input, null, 2), language: "json" }, computer: { type: "code", code: "Studio" },
      host: { type: "code", code: sendsLine(1, "Google") },
      source: { type: "rows", rows: [{ label: "Price", value: priceLine({ usd: 0.134 }) }, { label: "MOSS Pictures says", value: "Gemini 3 Pro Image from Google · 1 picture · about $0.134" }] },
    },
    options: [{ id: "once", kind: "approve", label: "Allow once" }, { id: "always", kind: "approve", label: "Always allow", remember: "always" }, { id: "deny", kind: "deny", label: "Deny" }],
  } as unknown as Parameters<typeof sealedCard>[0];
  const say = cardSay({ card, effect: "purchase", bot: "maple", name: "Maple", computers: ["Studio"], rule: { kind: "plugin-tool", target: name }, words: { title: "Use MOSS Pictures?", labels: { host: "Leaves your environment", source: WHAT_IT_COSTS }, acts: ["host", "source", "detail"] } });
  engine.raise(sealedCard({ ...card, say } as typeof card));
}
if (wordsJa) engine.raise(sealedCard({
  computer: "Studio", session: "bot:fern", bot: "fern", origin: "bot", issuedAt: Date.now() - 20_000, expiresAt: null, id: "card_fern_level", kind: "change", change: "core-setting",
  fields: { title: { type: "text", text: "Raise the approval level?" }, detail: { type: "rows", rows: [{ label: "Environment", value: "Studio", name: true }, { label: "Setting", value: "Studio's level", name: true }, { label: "ID", value: "computer.level", name: true }, { label: "To", value: "automatic", name: true }, { label: "Wanted by", value: "The routine Morning", name: true }] } },
  options: [{ id: "approve", kind: "approve", label: "Raise" }, { id: "deny", kind: "deny", label: "Don't" }],
  say: { ask: "Raise the approval level?", labels: { title: "Request", detail: "Details" }, said: ["title"], title: "Raise the approval level?", line: "The routine Morning wants to raise the approval level.", acts: ["detail"] },
} as unknown as Parameters<typeof sealedCard>[0]));
if (japanese) {
  await engine.bots.create({ name: "Wren", face: { shape: "tile", color: "orchid", eyes: "round" } }, { kind: "user" });
  engine.setTalk("wren", []);
  engine.say("wren", { type: "user_message", text: "4月分の領収書を確認してください。", clientName: "MOSS" });
  engine.say("wren", { type: "agent_error", code: "malformed_request", detail: "messages.84.content.0.tool_result",
    message: "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue." });
  engine.say("wren", { type: "turn_completed", stopReason: "error" });
}
if (connectorPage) {
  // A connector's page in a bot's message (MCP Apps): one that shows, with an answer after it, and one whose connector is gone.
  for (const [bot, gone] of [["fern", undefined], ["cobalt", true]] as const) {
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: "How far did I walk this week?", clientName: "MOSS" });
    engine.sendPage(bot, "35 km in all. Saturday was the longest, with 8 km.", gone);
  }
  engine.say("fern", { type: "user_message", text: "Nice, more than last week", clientName: "MOSS" });
}
if (basic) {
  const scenes = [
    ["maple", "When could we meet tomorrow?", { type: "choices", items: ["Before lunch", "After 3 pm", "Friday instead"] }],
    ["brook", "What should we cook on Friday?", { type: "choices", items: ["Something quick", "Vegetable curry with rice and yoghurt, and enough left over for Saturday lunch", "Surprise me"] }],
    ["fern", "Where can I read about the train and metro?", { type: "links", items: [
      { title: "National rail", caption: "Routes and tickets", url: "https://www.cp.pt/" },
      { title: "Lisbon Metro", caption: "Lines and service updates", url: "https://www.metrolisboa.pt/" },
    ] }],
    ["cobalt", "Show me a few stops for a walk in Lisbon.", { type: "map", items: [
      { title: "Rossio", caption: "Start at the fountain", lat: 38.7139, lon: -9.1394 },
      { title: "Santa Catarina", caption: "Stop at the viewpoint", lat: 38.7093, lon: -9.1474 },
      { title: "Praça do Comércio", caption: "Finish by the river", lat: 38.7075, lon: -9.1365 },
    ] }],
    ["onyx", "Where did we leave the dashboard changes?", { type: "session", id: "c2", title: "Dashboard layout" }],
    ["kite", "Show me the two app icons.", { type: "photos", items: [
      { file: 1, title: "MOSS", caption: "The gold ball on a light tile" },
      { file: 2, title: "MOSS Code", caption: "The faceted gem on a dark tile" },
    ] }],
    // A message with words and components in it: its bubbles, and the components between them.
    ["juniper", "Are you a good cook", [
      "Ha, I'm named Cook, but I don't have hands or a stove, so I can't claim any kitchen skills of my own. I can help with the thinking side of it, though: recipes, meal plans, substitutions, scaling quantities, timing a big dinner, or working out what to make from what's in your fridge.",
      "What are you in the mood for?",
      { type: "choices", items: ["Dinner idea", "Use my leftovers", "Meal plan", "Baking help"] },
    ]],
    // An answer of three paragraphs, one with a list and one with a table: each paragraph in its own bubble.
    ["sage", "What can I cook with eggs and rice?", [
      "Egg fried rice. It takes ten minutes and one pan, and cold rice from yesterday works even better than fresh.",
      "Beat two eggs, scramble them quickly in a hot pan and take them out. Fry the rice with a little oil until it starts to jump, then add the eggs back with soy sauce and a spring onion.",
      "Want me to turn it into a shopping list?",
    ]],
    ["basil", "What do I need for it?", [
      "Not much, and you may have most of it at home.",
      "For two people:\n\n- 300 g cooked rice\n- 3 eggs\n- 2 spring onions\n- Soy sauce",
      "Shall I add the onions to your list?",
    ]],
    ["clove", "Which train should I take on Friday?", [
      "There are three good ones.",
      "All of them are direct:\n\n| Leaves | Arrives | Price |\n|---|---|---|\n| 8:05 | 11:10 | €24 |\n| 9:35 | 12:40 | €31 |\n| 12:05 | 15:10 | €19 |",
      "I'd take the one at 9:35: you arrive before lunch.",
    ]],
    ["ada", "Can you show all the moss-bot stuff you have", [
      "Here are the five forms I can use. I've shown the three I can demo right now.",
      "**1. Choices.** Tap a button and it sends those exact words.",
      { type: "choices", items: ["Morning", "Afternoon", "Evening"] },
      "**2. Links.** Tap to open a real public web page.",
      { type: "links", items: [
        { title: "Serious Eats", caption: "Recipes and kitchen science", url: "https://www.seriouseats.com/" },
        { title: "BBC Good Food", caption: "Everyday recipes", url: "https://www.bbcgoodfood.com/" },
      ] },
      "**3. Map.** Pins for places I know.",
      { type: "map", items: [
        { title: "Mercato Centrale", caption: "Florence", lat: 43.7765, lon: 11.2532 },
        { title: "Borough Market", caption: "London", lat: 51.5055, lon: -0.091 },
      ] },
      "Photos and a coding session are the other two: I need a picture or a session to show them.",
    ]],
  ] as const;
  // The person's answers to a bot's questions: several in one bubble, one alone, one skipped.
  const asked = [["q1", { "Which folder should I use?": "Delta", "What should the agent do once it is running?": "Anything" }], ["q2", { "Which model?": "The usual one" }], ["q3", { "Should I tell you when it is done?": "" }]] as const;
  await engine.bots.create({ name: "Wren", face: { shape: "tile", color: "orchid", eyes: "round" } }, { kind: "user" });
  for (const name of ["Sage", "Basil", "Clove"]) await engine.bots.create({ name, face: { shape: "tile", color: "orchid", eyes: "round" } }, { kind: "user" });
  engine.setTalk("wren", []);
  engine.say("wren", { type: "user_message", text: "Start an agent for me", clientName: "MOSS" });
  for (const [callId, answers] of asked) {
    engine.say("wren", { type: "question_asked", callId, questions: Object.keys(answers).map((question) => ({ question, header: "Agent", multiSelect: false, options: [] })) });
    engine.say("wren", { type: "question_resolved", callId, answers: callId === "q3" ? {} : answers, by: "user", toBot: true, ...(callId === "q3" ? { skipped: true } : {}) });
    engine.say("wren", { type: "user_message", text: "My answers to your questions:", answersQuestion: callId, clientName: "MOSS" });
  }
  const fenced = (block: unknown): string => ["```moss-bot", JSON.stringify(block), "```"].join("\n");
  for (const [bot, phrase, block] of scenes) {
    await engine.bots.edit(bot, { face: { shape: "tile", color: bot === "fern" ? "mint" : ["juniper", "ada", "sage", "basil", "clove"].includes(bot) ? "orchid" : "coral", eyes: "round" } });
    engine.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: bot[0]!.toUpperCase()+bot.slice(1), since: Date.now() });
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: phrase, clientName: "MOSS" });
    const files = "type" in block && block.type === "photos" ? ["moss/build/icons/256x256.png", "desktop/build/icons/256x256.png"].map((file, i) => ({
      n: i + 1, name: "Icon " + (i + 1), kind: "picture", state: "ok", preview: readFileSync(join(import.meta.dir, "../..", file)).toString("base64"),
    })) : undefined;
    engine.say(bot, { type: "assistant_message", text: "type" in block ? fenced(block) : block.map((x) => typeof x === "string" ? x : fenced(x)).join("\n\n"), files });
  }
}
if (tables) {
  Object.assign(engine.coding, { sessions, backends: backends(join(root, "../..")) });
  for (const name of ["Sage", "Basil", "Clove", "Hazel", "Linden", "Rowan", "Olive"]) await engine.bots.create({ name }, { kind: "user" });
  for (const { bot, asks, says } of [...Object.values(TABLES), ...Object.values(SESSIONS), ...Object.values(CODES)]) {
    await engine.bots.edit(bot, { face: { shape: "tile", color: "orchid", eyes: "round" } });
    engine.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: bot[0]!.toUpperCase() + bot.slice(1), since: Date.now() });
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: asks, clientName: "MOSS" });
    engine.say(bot, { type: "assistant_message", text: says });
  }
}
const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_TEST_FRONT: "1" };
delete env.MOSS_PROFILE;
delete env.ELECTRON_RUN_AS_NODE;
// A bot's files that lie on other environments: one to be got, one whose environment is off, one deleted from the library, one here.
if (sentFiles) {
  engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: "idle", name: "Maple", since: Date.now() });
  engine.setTalk("maple", []);
  engine.say("maple", { type: "user_message", text: "Can you send me the plan and the samples?", clientName: "MOSS" });
  engine.say("maple", { type: "reply_files", caption: "The plan, the samples, and the first draft.", files: ["garden-plan.pdf", "soil-samples.xlsx", "first-draft.md", "beds.svg"].map((name, i) => ({ n: i + 1, name, kind: "file", state: "ok" })) });
  engine.files.set(1, { on: "Studio" }).set(2, { exists: undefined, on: "Laptop", state: "away", why: "soil-samples.xlsx is on Laptop, which can't be reached now. Try again when it is back." }).set(3, { exists: undefined, state: "deleted", why: "first-draft.md was deleted from the library." });
}
// A page a bot sent, opened from the conversation in a tab.
if (process.env.MOSS_RENDER_SCENES === "file-source") {
  const page = join(home, "Weekend.html");
  writeFileSync(page, `<!doctype html>\n<meta name="color-scheme" content="light dark">\n<title>Weekend</title>\n<style>\n  body { font: 16px/1.6 system-ui; margin: 9%; }\n  hr { opacity: .25; }\n</style>\n<h1>Weekend</h1>\n<hr>\n<h3>Saturday</h3>\n<p>Walk along the harbour, then lunch at the market.</p>\n<h3>Sunday</h3>\n<p>Take the ferry to the island.</p>\n`);
  engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: "idle", name: "Maple", since: Date.now() });
  engine.setTalk("maple", []);
  engine.say("maple", { type: "user_message", text: "Can you make a page of the weekend?", clientName: "MOSS" });
  engine.say("maple", { type: "reply_files", caption: "Here it is.", files: [{ n: 1, name: "Weekend.html", kind: "file", state: "ok" }] });
  engine.files.set(1, { path: page });
}
if (process.env.MOSS_RENDER_SCENES?.startsWith("desktop-bar-tabs")) {
  const { drawnView } = await import("./drawn-view");
  const names = ["North Bay", "The old lighthouse", "Ferry landing", "Across the harbour", "Pine woods", "Market square", "Western headland", "The coastal path", "Salt marshes", "Sunset at the cove"];
  engine.feed.set({ subject: { kind: "bots", id: "maple" }, state: "idle", name: "Maple", since: Date.now() });
  engine.setTalk("maple", []);
  engine.say("maple", { type: "user_message", text: "Can I see the views from the walk?", clientName: "MOSS" });
  engine.say("maple", { type: "assistant_message", text: "Here they are in order.", message: "m2-aaaaa" });
  for (const start of [0, 5]) engine.say("maple", { type: "reply_files", of: "m2-aaaaa", message: "m2-aaaaa", files: names.slice(start, start + 5).map((name, i) => ({
    n: i + 1, name: name + ".png", kind: "picture", state: "ok", preview: drawnView(start + i + 2, 640, 360),
  })) });
}
// The pictures of one message in their row: five without a word, two, one, with an older message's titles, and of very different shapes with a document beside them.
if (process.env.MOSS_RENDER_SCENES === "photo-row") {
  const { drawnView } = await import("./drawn-view");
  const frame = (n: number, more: Record<string, unknown> = {}, width = 480, height = 270) => ({ n, name: `Frame ${n}.jpg`, kind: "picture", state: "ok", preview: drawnView(n, width, height), ...more });
  const film = "Which moments of the film are worth keeping?", five = [1, 2, 3, 4, 5].map((n) => frame(n));
  const titles = ["```moss-bot", JSON.stringify({ type: "photos", items: [{ file: 1, title: "The harbour" }, { file: 3, title: "Night", caption: "Just before the end" }] }), "```"].join("\n");
  const rows: [string, string, string, unknown[]][] = [
    ["maple", film, "Five of them, in the order they come.", five],
    ["onyx", film, "These two.", five.slice(0, 2)],
    ["kite", film, "This one, right at the start.", five.slice(0, 1)],
    ["fern", film, `Five moments.\n\n${titles}`, five],
    ["cobalt", "Send me the views and the plan.", "Here they are, with the plan.", [
      frame(1, { name: "Bay.jpg", title: "The whole bay", caption: "From the lighthouse, on a clear morning" }, 640, 180), { n: 2, name: "Trip plan.pdf", kind: "file", state: "ok" },
      frame(3, { name: "Tower.jpg" }, 180, 640), { n: 4, name: "Garden.jpg", kind: "picture", state: "ok" }, frame(5, { name: "Steps.jpg", title: "The steps" }, 240, 320)]],
  ];
  for (const [bot, asks, says, files] of rows) {
    engine.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: bot[0]!.toUpperCase() + bot.slice(1), since: Date.now() });
    engine.setTalk(bot, []);
    engine.say(bot, { type: "user_message", text: asks, clientName: "MOSS" });
    engine.say(bot, { type: "assistant_message", text: says, message: "m2-aaaaa" });
    engine.say(bot, { type: "reply_files", of: "m2-aaaaa", message: "m2-aaaaa", files });
  }
}
const dir = resolve(out);
if (process.env.MOSS_RENDER_SCENES?.startsWith("update-words")) {
  const { updatePages } = await import("./update-pages");
  await updatePages(join(dir, "pages"), process.env.MOSS_RENDER_SCENES === "update-words-ja" ? "ja" : "en");
}
const child = spawn(electron, [root, `--moss-render=${dir}`, ...(twice ? ["--moss-render-scale=2"] : [])], { env, stdio: ["ignore", "inherit", "inherit"] });
pid = child.pid;
const code = await new Promise<number | null>((r) => {
  const t = setTimeout(() => { child.kill("SIGKILL"); r(null); }, 1_200_000);
  child.on("exit", (c) => { clearTimeout(t); r(c); });
});
clearInterval(cardSetWatch);
await engine.close();
rmSync(home, { recursive: true, force: true });
const run = JSON.parse(readFileSync(join(dir, "render-run.json"), "utf8")) as { ok: boolean; written: string[] };
// Scenes asked for by name that draw nothing are a wrong name, not a good run.
const none = run.written.length === 0 && process.env.MOSS_RENDER_SCENES && process.env.MOSS_RENDER_MEASURE !== "1";
console.log(`render: ${run.ok && !none ? "ok" : "failed"}, ${run.written.length} pictures in ${dir} (exit ${code})${none ? `: no scene is named ${process.env.MOSS_RENDER_SCENES}` : ""}`);
process.exit(run.ok && !none && code === 0 ? 0 : 1);
