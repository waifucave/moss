// The `moss` unit (lane MA): MOSS, the bots app (apps/moss), from source, headless (offscreen, muted, nothing on the
// screen), against the real engine on the run's temp home with the bots as engine data (`MOSS_BOT_SOURCE=records`). Each
// row proves what a person sees in MOSS's own window, driven through its DevTools port with trusted input (clicks, typed
// text): no fake engine, no test-only call into MOSS's main process. What MOSS needs of a test build is three seams,
// compiled out of a real one: its window drawn offscreen (a headless window paints nothing, and a card's visibility
// reading would never say it shows), a file that says whether its window is in front (a headless window is never the
// focused one), and its answer key kept in a file beside the run's throwaway keychain (so the run can sign with it, as an
// attacker holding MOSS's key would, and MOSS registers the same key after a restart).
//
// Its rows run in order on one home, one engine and one MOSS: the list (Alpha offered by default), a message and its
// reply, the approval card (refused without a press, refused signed as MOSS Code, taken on a real press), the card
// placed off MOSS while it isn't in front, the side panel's live picture and routines, the Plugins page's tool setting,
// a bot's instructions edited in Settings, making bots (the person's and a bot's MakeBot), and archive and bring back.
// Kept apart from run.ts: run.ts gives it the run's helpers (`MossUnitCtx`) and records its rows.
import { HEARD, LISTEN, missed, type Landed } from "./press-landed";
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { instructionsEditRule, LEVELS, programCardAnswerSigningInput } from "../../packages/protocol/src/index";
import { answerKeyStatement } from "../../packages/core/src/devices/registry";
import { Cdp } from "./cdp";
import { barProblem, edgeProblem } from "./bar-look";
import type { MossClient } from "./client";
import { MOSS_PAGE_STEP, mossPageRow } from "./moss-page-step";
import { desktopLogin } from "./desktop-login";
import type { FakeProvider, FakeRequest } from "./fake-anthropic";
import type { Status } from "./steps";

export const MOSS_LIST_STEP = "MOSS (the bots app) on a fresh home where only MOSS has run (no MOSS Code, no single answer key) and the bots are engine data: its list shows MOSS, the default bot (her record made by default, her face pinned to the coral tile with round eyes), with her face drawn from those pins and her mood in words, and only the engine's bots";
export const MOSS_MESSAGE_STEP = "MOSS: a message typed and sent in MOSS's conversation reaches her one conversation (the record's main session), and her reply is drawn there as text; markup in a message stays text";
export const MOSS_UNDER_SETTINGS_STEP = "MOSS: a bot's question that comes while Settings is open with words in its search is said by one line over it; a press leads to the bot's conversation, the question is answered there, and Settings is back with the words";
export const MOSS_CARD_STEP = "MOSS: an approval card from MOSS's turn is drawn in her conversation in MOSS's window by the router; an answer with no press of the person's is refused by MOSS, one signed as MOSS Code with MOSS's key is refused by the engine, and a real press on its sealed Approve is taken, signed with MOSS's own registered key (program moss) on a computer with no other answer key";
export const MOSS_AWAY_STEP = "MOSS not in front: the router places MOSS's next card off MOSS's window (the engine's card.placement) and MOSS draws none; in front again, the card comes back into her conversation and a press there answers it";
export const MOSS_PANEL_STEP = "MOSS's side panel: MOSS's live picture from her tool, watch only (a click on it reaches nothing), with the publisher's name, and her routines; the plugin that publishes it added behind its OK card, pressed in MOSS's strip";
export const MOSS_TOOLS_STEP = "MOSS's Plugins page: a plugin's tool set off there is off in the engine's tool.permissions, and MOSS's next turn isn't offered it (it was before)";
export const MOSS_INSTRUCTIONS_STEP = "MOSS's Settings: MOSS's instructions shown as they are now, edited in place and saved by the person with no card (instructionsEditRule: the person's own edit is free); her next turn is given them";
export const MOSS_MAKE_STEP = "MOSS: a bot made from the list's + (the person's bot.create, on a model chosen there from the ones the person has set up) opens on its own conversation and answers; that bot's MakeBot raises the person's OK card in MOSS naming the maker, and once pressed the new bot is listed, made by it";
export const MOSS_EDITOR_STEP = "MOSS's Settings, a bot's own page (the bot editor, MOSS Code's old rows 14 and 15): its name, model and instructions edited there are kept: the engine's record has them, the list shows the new name, and the page opened again shows all three";
export const MOSS_QUESTION_STEP = "MOSS: a bot's question (AskUserQuestion) is an open card that waits for no turn: it is drawn in her conversation with its words and a row for each option, the call returned at once with the fixed words and her turn ended, and the bot's \"Needs you\" shows in the list while her face asks above her name; it is still shown when the window's page is opened again; a press on an option answers it (session.answer, the person's own press), shows on the question itself and reaches her as the person's own message that starts a turn, and \"Needs you\" goes; a second question answered in the person's own words in the message box closes in its place, reaches her as their message, and nothing is open; a Write asked for next in the same conversation raises its card, is approved by a press and writes its file. NOT in this row: quitting and starting the engine with a card open and answering after (this unit has no engine-restart step); that is covered by host tests (restart, crash, answer recorded but not yet sent)";
export const MOSS_QUESTION_KEPT_STEP = "MOSS: a bot's questions half answered: two choices picked and own words in the message box, another bot opened and this one again, and they stand; Send gives the bot exactly those; a question answered from elsewhere meanwhile stands answered, with nothing left of what was begun, there or in the next question";
export const MOSS_FAILED_TURN_STEP = "MOSS: a turn that fails in MOSS's conversation says why on one card with nothing to press; the person writes again, the card goes, and the next turn completes";
export const MOSS_ARCHIVE_STEP = "MOSS's Settings: a bot archived leaves the list and is listed under Archived bots; brought back, it is in the list again with its conversation whole";
export const MOSS_LONG_STEP = "MOSS: a long conversation the home already holds (a bot whose one conversation has 20,000 events, as the upgrade's copy brings the owner's): it opens on its latest page, scrolling up with the wheel reads the pages before it from the engine with the message under the eye kept in place, and the oldest message is reached by scrolling; its first paint and its page loads are timed";
export const MOSS_ROUTINE_RUN_STEP = "MOSS's side panel: Run now on MOSS's routine starts it at once (routine.runNow, the person's press), its run is in routine.runs, its report reaches her conversation as a notification only she sees (no raw result drawn), and her own written reply to it is drawn; a second routine whose report finds nothing new ends its turn saying nothing: no message drawn, no raw result, and her row's unread state unchanged";
export const MOSS_ROUTINE_PAUSE_STEP = "MOSS's side panel: Pause on MOSS's routine pauses it (routine.edit: its file says paused, the engine lists it paused, Run now is off); Resume runs it again on its schedule (the file's paused taken out)";
export const MOSS_ROUTINE_EDIT_STEP = "MOSS's side panel: Edit on MOSS's routine shows what it does as its file has it now (routine.get) and saves a new name, schedule and instructions to its file (routine.edit), where it runs among them, with no model of its own; a routine whose file names a level above the computer's works at the computer's, with no card, and an edit to it takes the level out";
export const MOSS_MEMORY_STEP = "MOSS's Settings, a bot's own page: its memory folder's files listed as the engine serves them (memory.list), and a file opened shows its text as text (memory.read), read only";
export const MOSS_ROUTINE_FAIL_STEP = "MOSS's side panel: a routine whose run fails (Run now on MOSS's routine, its model's call refused) tells her it failed and why as a notification she writes up in her conversation, with no raw result drawn";
export const MOSS_DROP_STEP = "MOSS's composer: a file dropped on it is named in the composer, Send carries it to the bot, and the bot's turn names its folder-tree path";
export const MOSS_SET_UP_STEP = "MOSS: her bot proposes a service the person sets up by hand (Suggest): a small card asks \"Set up Google?\"; a press on Set up opens Google's own page in MOSS's Settings, with its steps, its two fields and Turn on, and turns nothing on";
export const MOSS_TICKS_STEP = "MOSS's plugin OK card with three boxes: the person unticks one in MOSS's window, looks at another app, finds the boxes as they left them and presses Approve; the engine runs the plugin and the two ticked boxes and keeps the third off";
export const MOSS_STATUS_STEP = "MOSS: while MOSS's turn runs her conversation shows ONE plain status line (no tool name, no argument, not a control) and her list row says the same short phrase; when the turn ends the line is gone, and no tool row or \"Used …\" line was ever drawn";
export const MOSS_SMALL_STEP = "MOSS's small window: while her turn works with the whole screen MOSS's window is 380 by 520 with her conversation, its box and Stop; Stop pressed there ends the turn at once, and the window is back at its own size (Linux and Windows runners: a Mac asks for a permission none has)";
export const MOSS_GLASS_STEP = "MOSS's glass: where the window has a material, a vivid colour painted under the page shows through neither the strip of bots nor the conversation, in light and dark, each on its own solid ground; what scrolls under the conversation's head goes soft towards the window's edge and can't be read there, light and dark; the first message and the newest keep clear of the head; where the window has none, the strip is the same solid colour";
export const MOSS_CHARACTER_STEP = "MOSS: a bot is given a character on its look page, from the ones the character plugins bring, and it stands at the top of the bot's chat in the place of its face, no lower than the face did; taken away there, the face is back";
export const MOSS_BOTH_KEYS_STEP = "MOSS beside MOSS Code on one computer: with MOSS Code's own answer key registered too, MOSS still answers its card with its own key (program moss), and MOSS Code's connection can't answer a card MOSS draws, even signed with MOSS Code's own key";

/** The unit's rows, in the order it runs them. */
export const MOSS_STEPS: readonly string[] = [MOSS_LIST_STEP, MOSS_MESSAGE_STEP, MOSS_STATUS_STEP, MOSS_SMALL_STEP, MOSS_QUESTION_STEP, MOSS_UNDER_SETTINGS_STEP, MOSS_CARD_STEP, MOSS_AWAY_STEP, MOSS_PANEL_STEP, MOSS_TICKS_STEP, MOSS_PAGE_STEP, MOSS_TOOLS_STEP, MOSS_SET_UP_STEP, MOSS_INSTRUCTIONS_STEP, MOSS_MAKE_STEP, MOSS_QUESTION_KEPT_STEP, MOSS_EDITOR_STEP, MOSS_FAILED_TURN_STEP, MOSS_ARCHIVE_STEP, MOSS_LONG_STEP, MOSS_ROUTINE_RUN_STEP, MOSS_ROUTINE_PAUSE_STEP, MOSS_ROUTINE_EDIT_STEP, MOSS_MEMORY_STEP, MOSS_ROUTINE_FAIL_STEP, MOSS_DROP_STEP, MOSS_GLASS_STEP, MOSS_CHARACTER_STEP, MOSS_BOTH_KEYS_STEP];

/** The unit's daemon: the bots as engine data (lane MC1 makes it the default; until then the unit sets it). */
export const MOSS_ENV: Readonly<Record<string, string>> = { MOSS_BOT_SOURCE: "records" };

interface CardSeen { id: string; hash: string; kind: string; bot?: string; session?: string; options: { id: string; kind: string; remember?: string }[]; fields?: unknown }
type Placement = { kind: "conversation" | "strip"; program: string; window: string } | { kind: "island" } | { kind: "elsewhere" };
interface RecordView { id: string; name: string | { en: string }; mainSession: string; model?: string; face?: { shape?: string; color?: string; eyes?: string; temper?: string }; madeBy: { kind: string; id?: string } }

/** What run.ts gives the unit. */
export interface MossUnitCtx {
  root: string;
  home: string;
  userHome: string;
  logs: string;
  fake: FakeProvider;
  /** The run's environment for a child (its temp home, profile, keychain service and file). */
  env(): Record<string, string>;
  startChild(name: string, cmd: string, args: string[], env: Record<string, string>): { proc: ChildProcess; log: string };
  endChild(proc: ChildProcess): Promise<boolean>;
  alive(proc: ChildProcess): boolean;
  until<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
  readLog(path: string): string;
  /** The run's own connection: the `app` role with MOSS's surface, so the home sees no MOSS Code hello (a home where only
   *  MOSS has run); it reports no presence and draws nothing. */
  driver(): Promise<{ client: MossClient; result: Record<string, unknown> }>;
  /** A new connection in the `app` role with these hello fields; the run closes it at its end (not before: today's engine
   *  stops when the newest app connection goes, the pair's rule until the background host's lane). */
  helloAs(extra: Record<string, unknown>): Promise<{ client: MossClient; result: Record<string, unknown> }>;
  freePort(): number;
  /** MOSS built from this checkout (a test build): its Electron and the app folder. */
  mossApp(): { exe: string; args: string[] };
  record(name: string, status: Status, detail: string): void;
  statusOf(err: unknown): Status;
  why(err: unknown): string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The fake provider's directive to call a tool (workshop-step.ts `callText`'s form, kept here so the step table that
 *  lists these rows imports nothing of the window steps). */
const callText = (tool: string, input: Record<string, unknown>): string => `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input).replace(/ACCEPTANCE-/g, "ACCEPTANCE\\u002D")}`;
const nameOf = (n: string | { en: string }) => (typeof n === "string" ? n : n.en);

/** Runs the unit's rows; each records its own result, and a row that can't start (MOSS never came up) records why. */
export async function mossUnit(x: MossUnitCtx): Promise<void> {
  let app: { proc: ChildProcess; log: string } | undefined;
  let cdp: Cdp | undefined;
  let c: MossClient | undefined;
  const front = join(x.root, "moss-front");
  const keyFile = join(x.root, "moss-answer-key");
  const glassFile = join(x.root, "moss-glass");
  const appearanceFile = join(x.root, "moss-appearance");
  const done = new Set<string>();
  let shown: MossWindow | undefined;
  const row = async (name: string, run: () => Promise<string>): Promise<void> => {
    done.add(name);
    try {
      x.record(name, "PASS", await run());
    } catch (err) {
      // What MOSS's window showed at the failure, in words, for the table, and its picture and page errors in the kept logs.
      const seen = shown === undefined ? "" : await shown.eval<string>("(document.querySelector('.middle')?.innerText ?? document.body.innerText).replace(/\\s+/g, ' ').slice(0, 240)").catch((e: unknown) => `(the page didn't answer: ${String((e as Error)?.message ?? e).slice(0, 80)})`);
      const shot = shown === undefined ? "" : await shown.failureShot(x.logs, MOSS_STEPS.indexOf(name) + 1).catch(() => "");
      x.record(name, x.statusOf(err), `${x.why(err)}${seen !== "" ? ` [MOSS showed: ${seen}]` : ""}${shot}`);
    }
  };
  try {
    const d = await x.driver();
    c = d.client;
    const device = String(d.result.device);
    await c.request("events.subscribe", { areas: ["sessions", "approvals", "bots", "surfaces"] }).catch(() => undefined);
    writeFileSync(front, "front");
    const port = x.freePort();
    const built = x.mossApp();
    const env = {
      ...x.env(),
      MOSS_USER_DATA: join(x.root, "moss-user-data"),
      MOSS_TEST_DEBUG: "1",
      MOSS_TEST_ANSWER_KEY: keyFile,
      MOSS_TEST_MAIN_FRONT_FILE: front,
      MOSS_TEST_GLASS: glassFile,
      MOSS_TEST_APPEARANCE_FILE: appearanceFile,
    };
    app = x.startChild("moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], env);
    await x.until("MOSS's DevTools port", 120_000, async () => {
      if (!x.alive(app!.proc)) x.fail(`MOSS exited (${app!.proc.exitCode ?? app!.proc.signalCode}): ${x.readLog(app!.log).trim().split("\n").slice(-4).join(" | ").slice(0, 400)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    const w = new MossWindow(x, cdp!, app.log);
    await w.main();
    shown = w;
    const s: UnitState = { x, c, w, device, front, keyFile, glassFile, appearanceFile, appLog: app.log };
    await row(MOSS_LIST_STEP, () => listRow(s));
    await row(MOSS_MESSAGE_STEP, () => messageRow(s));
    // Before any row that fails a session: the engine's feed keeps a bot "stuck" while any of its sessions has failed.
    await row(MOSS_STATUS_STEP, () => statusRow(s));
    await row(MOSS_SMALL_STEP, () => smallRow(s));
    await row(MOSS_QUESTION_STEP, () => questionRow(s));
    await row(MOSS_UNDER_SETTINGS_STEP, () => underSettingsRow(s));
    await row(MOSS_CARD_STEP, () => cardRow(s));
    await row(MOSS_AWAY_STEP, () => awayRow(s));
    await row(MOSS_PANEL_STEP, () => panelRow(s));
    await row(MOSS_TICKS_STEP, () => ticksRow(s));
    await row(MOSS_PAGE_STEP, async () => {
      await openBot(s, "alpha", "MOSS");
      const { mainSession: session } = await alpha(s.c), before = await cardIds(s.c);
      return mossPageRow(s, { call: callText, turn: (text, reply) => turnInMoss(s, "MOSS", session, text, reply),
        approve: async (card) => { await s.w.pressApprove((await newCard(s, before, "the connector's OK card", (k) => k.id === card || k.kind === "plugin-ok", 30_000)).id); } });
    });
    await row(MOSS_TOOLS_STEP, () => toolsRow(s));
    await row(MOSS_SET_UP_STEP, () => setUpRow(s));
    await row(MOSS_INSTRUCTIONS_STEP, () => instructionsRow(s));
    await row(MOSS_MAKE_STEP, () => makeRow(s));
    // After it: a second bot to go to.
    await row(MOSS_QUESTION_KEPT_STEP, () => questionKeptRow(s));
    await row(MOSS_EDITOR_STEP, () => editorRow(s));
    await row(MOSS_FAILED_TURN_STEP, () => failedTurnRow(s));
    await row(MOSS_ARCHIVE_STEP, () => archiveRow(s));
    await row(MOSS_LONG_STEP, () => longRow(s));
    await row(MOSS_ROUTINE_RUN_STEP, () => routineRunRow(s));
    await row(MOSS_ROUTINE_PAUSE_STEP, () => routinePauseRow(s));
    await row(MOSS_ROUTINE_EDIT_STEP, () => routineEditRow(s));
    await row(MOSS_MEMORY_STEP, () => memoryRow(s));
    await row(MOSS_ROUTINE_FAIL_STEP, () => routineFailRow(s));
    await row(MOSS_DROP_STEP, () => dropRow(s));
    await row(MOSS_GLASS_STEP, () => glassRow(s));
    await row(MOSS_CHARACTER_STEP, () => characterRow(s));
    // Last: it registers MOSS Code's key, so the home is no longer one where only MOSS has run.
    await row(MOSS_BOTH_KEYS_STEP, () => bothKeysRow(s));
  } catch (err) {
    const why = `MOSS couldn't be started and driven: ${x.why(err)}`;
    for (const name of MOSS_STEPS) if (!done.has(name)) x.record(name, x.statusOf(err), why);
  } finally {
    cdp?.close();
    c?.close();
    if (app !== undefined) await x.endChild(app.proc);
  }
}

/** The upgrade's old conversation in MOSS (the upgrade's row "the old conversation is listed and opens"): MOSS started from
 *  source on the upgraded home, beside MOSS Code, its list shows the bot, a click on its row opens its conversation, and a
 *  bot bubble holding `text` (the old run's reply) is drawn there. MOSS is then put behind (its front file says `back`), so
 *  the rows after it are MOSS Code's, and it stays up until the run ends (the run's children are ended then): today's
 *  engine stops when the newest app connection goes. What it saw, in words. */
export async function mossShowsOldConversation(x: MossUnitCtx, o: { bot: string; name: string; text: string; keep?: { port?: number; log?: string } }): Promise<string> {
  const front = join(x.root, "moss-front");
  const keyFile = join(x.root, "moss-answer-key");
  writeFileSync(front, "front");
  const port = x.freePort();
  const built = x.mossApp();
  const env = { ...x.env(), MOSS_USER_DATA: join(x.root, "moss-user-data"), MOSS_TEST_DEBUG: "1", MOSS_TEST_ANSWER_KEY: keyFile, MOSS_TEST_MAIN_FRONT_FILE: front };
  const app = x.startChild("moss-app", built.exe, [...built.args, "--mute-audio", "--moss-headless", `--remote-debugging-port=${port}`], env);
  // MOSS stays up after the row: a later row of the same run looks at its window again through this port.
  if (o.keep !== undefined) { o.keep.port = port; o.keep.log = app.log; }
  let cdp: Cdp | undefined;
  try {
    await x.until("MOSS's DevTools port", 120_000, async () => {
      if (!x.alive(app.proc)) x.fail(`MOSS exited (${app.proc.exitCode ?? app.proc.signalCode}): ${x.readLog(app.log).trim().split("\n").slice(-4).join(" | ").slice(0, 400)}`);
      try { cdp = await Cdp.connect(port); return true; } catch { return undefined; }
    }, 500);
    const w = new MossWindow(x, cdp!, app.log);
    await w.main();
    const listed = await w.waitFor<number>(`${o.name}'s row in MOSS's list`, `document.querySelector(${JSON.stringify(`[data-bot-row="${o.bot}"]`)}) ? document.querySelectorAll('[data-bot-row]').length : null`, 60_000);
    await w.click(`[data-bot-row=${JSON.stringify(o.bot)}]`);
    await w.waitFor(`${o.name}'s conversation open in MOSS`, `!!document.querySelector(${JSON.stringify(`main.conversation[aria-label="${o.name}'s conversation"]`)})`);
    const said = await w.waitFor<string>(`the old reply ("${o.text}") drawn in ${o.name}'s conversation in MOSS`, `[...document.querySelectorAll('.bubble--bot')].map((b) => b.textContent).find((t) => t.includes(${JSON.stringify(o.text)})) ?? null`, 60_000)
      .catch(async (err: unknown) => {
        const seen = await w.eval<string>("(document.querySelector('.middle')?.innerText ?? document.body.innerText).replace(/\\s+/g, ' ').slice(0, 240)").catch(() => "");
        const shot = await w.failureShot(x.logs, 0).catch(() => "");
        return x.fail(`${x.why(err)}${seen !== "" ? ` [MOSS showed: ${seen}]` : ""}${shot}`);
      });
    const bubbles = await w.eval<number>("document.querySelectorAll('.bubble--bot, .bubble--user').length");
    return `MOSS (from source, beside MOSS Code) lists ${listed} bot(s) with ${o.name}; her conversation opened from her row and drew ${bubbles} message(s), the old reply "${said.trim().slice(0, 60)}" among them`;
  } finally {
    writeFileSync(front, "back");
    cdp?.close();
  }
}

/** The upgrade's bots row in MOSS (bot-move-upgrade-step.ts): MOSS, left up by `mossShowsOldConversation` (its DevTools
 *  `port`), opens its Settings, and every archived bot in `bots` is listed under Archived bots. What it saw, in words. */
export async function mossListsArchived(x: MossUnitCtx, at: { port: number; log: string }, bots: readonly { id: string }[]): Promise<string> {
  const cdp = await Cdp.connect(at.port);
  try {
    const w = new MossWindow(x, cdp, at.log);
    await w.main();
    await w.click("[data-person]");
    await w.click(".list__bottom .nav-item.account");
    await w.click(`[data-section="archived"]`);
    const ids = JSON.stringify(bots.map((b) => b.id));
    const shown = await w.waitFor<number>(`the ${bots.length} archived bots under Archived bots in MOSS's Settings`, `(() => { const want = ${ids}; const have = new Set([...document.querySelectorAll('[data-archived-bot]')].map((e) => e.getAttribute('data-archived-bot'))); return want.every((id) => have.has(id)) ? have.size : null; })()`, 30_000)
      .catch(async (err: unknown) => {
        const have = await w.eval<string>("[...document.querySelectorAll('[data-archived-bot]')].map((e) => e.getAttribute('data-archived-bot')).join(', ')").catch(() => "");
        const shot = await w.failureShot(x.logs, 90).catch(() => "");
        return x.fail(`${x.why(err)} [listed: ${have || "none"}]${shot}`);
      });
    return `MOSS's Settings list all ${bots.length} under Archived bots (${shown} there)`;
  } finally {
    cdp.close();
  }
}

interface UnitState {
  x: MossUnitCtx;
  c: MossClient;
  w: MossWindow;
  device: string;
  front: string;
  keyFile: string;
  /** The test build's glass seam and appearance seam (main/index.ts): files the row writes. */
  glassFile: string;
  appearanceFile: string;
  appLog: string;
  /** The tag of the plugin the panel row added, for the tools row. */
  feedPlugin?: string;
  /** The bot the make row made, for the archive row. */
  made?: string;
  /** The routine Alpha made in the panel row, for the routine rows. */
  routine?: { id: string; name: string };
}

/** MOSS's window through its DevTools port: its own page (`moss-app://app/`) and the sealed card frames in it. */
export class MossWindow {
  private session: string | undefined;
  constructor(private readonly x: Pick<MossUnitCtx, "until" | "fail" | "readLog" | "why" | "logs">, readonly cdp: Cdp, private readonly log: string) {}

  /** The window's own page, once it has drawn. */
  async main(): Promise<string> {
    if (this.session !== undefined) return this.session;
    const doc = await this.x.until("MOSS's window (moss-app://app/) drawn", 60_000, async () => (await this.cdp.documents()).find((d) => d.url.startsWith("moss-app://app/")), 300);
    this.session = doc.session;
    return doc.session;
  }

  /** The window's picture and its pages' errors at a failure, into the run's logs; a note naming them. */
  async failureShot(dir: string, n: number): Promise<string> {
    const r = await this.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, await this.main());
    const file = join(dir, `moss-row-${n}.png`);
    writeFileSync(file, Buffer.from(r.data, "base64"));
    const errors = this.cdp.console.filter((e) => e.level === "exception" || e.level === "error").slice(-4).map((e) => `${e.url.slice(0, 40)}: ${e.text.slice(0, 160)}`);
    return ` (picture: logs/moss-row-${n}.png${errors.length > 0 ? `; page errors: ${errors.join(" | ")}` : ""})`;
  }

  async eval<T = unknown>(js: string): Promise<T> {
    return (await this.cdp.evaluate(await this.main(), js)) as T;
  }

  /** Waits for a page expression to be truthy (JSON-able); its value. */
  async waitFor<T = unknown>(what: string, js: string, ms = 30_000): Promise<T> {
    return this.x.until(what, ms, async () => {
      const v = await this.eval<T>(js).catch(() => undefined);
      return v === null || v === undefined || v === false || v === "" ? undefined : v;
    }, 250);
  }

  /** A trusted click on the first element matching `selector` (or holding `text`), as a person's. */
  async click(selector: string, text?: string): Promise<void> {
    const s = await this.main();
    // A person presses what is there when they press: once the page has no read on its way (`data-loading`, MOSS's
    // Settings pages: a card that fills in above a button moves it from under a press measured a moment before, row 107's
    // miss), the target's point is measured until it holds still across two readings and the element at it is the target.
    // The pointer is on it before it is pressed, and it is measured once more under the pointer: a card in the conversation stands still from
    // then on (card-hold.ts), and until then what comes in may still push it.
    let last: { x: number; y: number } | undefined;
    let on: { x: number; y: number } | undefined;
    let moved = 0;
    let loading = false;
    /** What stood in the way at the last look, for a press that never could be made. */
    let seen = "";
    const at = await this.x.until(`the window's ${selector}${text !== undefined ? ` "${text}"` : ""}, holding still with nothing loading`, 20_000, async () => {
      loading = await this.eval<boolean>("!!document.querySelector('[data-loading]')").catch(() => false);
      if (loading) { last = undefined; seen = "something is loading"; return undefined; }
      const p = await this.cdp.centerOf(s, selector, text);
      if (p === undefined) { last = undefined; seen = "it isn't drawn in a place a press can land"; return undefined; }
      const steady = last !== undefined && Math.abs(last.x - p.x) < 1 && Math.abs(last.y - p.y) < 1;
      if (last !== undefined && !steady) moved++;
      last = p;
      if (!steady) { seen = `it moved to ${Math.round(p.x)}, ${Math.round(p.y)}`; return undefined; }
      const hit = await this.eval<boolean>(`((x, y, sel, text) => { const t = document.elementFromPoint(x, y); const el = t && t.closest(sel); return !!el && (text === null || (el.innerText || el.getAttribute('aria-label') || '').includes(text)); })(${p.x}, ${p.y}, ${JSON.stringify(selector)}, ${JSON.stringify(text ?? null)})`).catch(() => false);
      if (!hit) { seen = `at ${Math.round(p.x)}, ${Math.round(p.y)} of ${await this.eval<string>(`((x, y) => { const t = document.elementFromPoint(x, y); return innerWidth + " x " + innerHeight + " stands " + (t ? t.tagName.toLowerCase() + "." + String(t.className.baseVal ?? t.className).slice(0, 80) : "nothing"); })(${p.x}, ${p.y})`).catch(() => "?")}`; return undefined; }
      if (on !== undefined && Math.abs(on.x - p.x) < 1 && Math.abs(on.y - p.y) < 1) return p;
      on = p;
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
      return undefined;
    }, 150).catch((err: unknown) => { throw seen === "" || !(err instanceof Error) ? err : Object.assign(err, { message: `${err.message}; ${seen}` }); });
    if (moved > 0) console.error(`acceptance: MOSS click: ${selector}${text !== undefined ? ` "${text}"` : ""} moved ${moved} time(s) before it held still; pressed where it settled`);
    const what = `${selector}${text !== undefined ? ` "${text}"` : ""}`;
    await this.eval(LISTEN(selector, text)).catch(() => undefined);
    await this.cdp.click(s, at.x, at.y);
    await sleep(150);
    // A press that opened another page leaves nothing to ask.
    const landed = await this.eval<Landed | null>(HEARD).catch(() => null);
    const miss = missed(what, at, landed);
    if (miss !== undefined) this.x.fail(miss);
    if (landed?.hit === true && !landed.clicked) console.error(`acceptance: MOSS click: the press came down on ${what}, and no click came of it there`);
  }

  /** Types into a field the way the keyboard does (focused by a click, its old text selected, the new text inserted). */
  async type(selector: string, text: string): Promise<void> {
    await this.click(selector);
    await this.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select?.(); return true; })()`);
    await this.cdp.send("Input.insertText", { text }, await this.main());
    await sleep(150);
  }

  /** The sealed frame MOSS drew for a card in its window, by the card's id. */
  async cardFrame(cardId: string, ms = 30_000): Promise<{ session: string; url: string; text: string }> {
    const prefix = `moss-sealed://card/${encodeURIComponent(cardId)}/own`;
    return this.x.until(`the card ${cardId}'s sealed frame in MOSS's window`, ms, async () => (await this.cdp.documents()).find((d) => d.url.startsWith(prefix)), 300);
  }

  /** A person's click on one of a card's boxes in MOSS's window (a trusted click in the card's frame, after the card is scrolled to it);
   *  what the box says after: ticked or not. */
  async toggleBox(cardId: string, boxId: string): Promise<boolean> {
    const doc = await this.cardFrame(cardId);
    const sel = `input[data-id=${JSON.stringify(boxId)}]`;
    const at = await this.x.until(`the card ${cardId}'s box ${boxId}`, 15_000, () => this.cdp.centerOf(doc.session, sel), 250);
    await this.eval(`((id, y) => {
      const f = document.querySelector('iframe[data-card-frame="' + id + '"]');
      if (!f) return false;
      let p = f.parentElement;
      while (p && !(p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
      if (!p) return true;
      const pr = p.getBoundingClientRect(), fr = f.getBoundingClientRect();
      p.scrollTop += (fr.top + y) - (pr.top + pr.height / 2);
      return true;
    })(${JSON.stringify(cardId)}, ${at.y})`);
    // Pressed once the card stands at its own height (`data-card-painted`: drawn, and as tall as its page said; the page has that height too) and the box
    // holds still. The box's own place says nothing of the first: in the small frame a card starts in it held still for most of a second, scrolled
    // to the middle, then the frame grew and the line above it was where the box had been (run 51835858287).
    const pageHigh = () => this.cdp.evaluate(doc.session, "window.innerHeight").catch(() => undefined) as Promise<number | undefined>;
    let last: { x: number; y: number; high: number } | undefined, same = 0, why = "nothing read";
    const now = await this.x.until(`the card ${cardId} at its own height and its box ${boxId} holding still`, 15_000, async () => {
      const frame = await this.eval<{ painted: boolean; high: number } | null>(`(() => { const c = document.querySelector('[data-card=${JSON.stringify(cardId)}]'), f = c?.querySelector('iframe[data-card-frame]'); return f ? { painted: c.hasAttribute('data-card-painted'), high: f.clientHeight } : null; })()`);
      const high = await pageHigh(), c = await this.cdp.centerOf(doc.session, sel);
      why = `frame ${JSON.stringify(frame)}, its page ${high} high, the box at ${JSON.stringify(c)}`;
      if (c === undefined || frame === null || !frame.painted || high === undefined || Math.abs(high - frame.high) > 1) { last = undefined; same = 0; return undefined; }
      same = last !== undefined && last.high === high && Math.abs(c.x - last.x) < 1 && Math.abs(c.y - last.y) < 1 ? same + 1 : 0;
      last = { x: c.x, y: c.y, high };
      return same >= 3 ? last : undefined;
    }, 200).catch((err: unknown) => this.x.fail(`${this.x.why(err)} (${why})`));
    // One click, and what it reached: a box that took the click and stayed ticked is MOSS's fault, a click that reached something else says what.
    await this.cdp.evaluate(doc.session, "void (window.__reached = undefined, document.addEventListener('click', (e) => { const t = e.target, i = t.closest?.('label')?.querySelector('input'); window.__reached ??= i ? i.dataset.id : t.tagName.toLowerCase() + ' \"' + (t.textContent || '').trim().slice(0, 60) + '\"'; }, { capture: true, once: true }))");
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: now.x, y: now.y, button: "none", buttons: 0 }, doc.session).catch(() => undefined);
    await this.cdp.click(doc.session, now.x, now.y);
    await sleep(200);
    const after = (await this.cdp.evaluate(doc.session, `({ ticked: document.querySelector(${JSON.stringify(sel)})?.checked ?? null, reached: window.__reached ?? null })`)) as { ticked: boolean | null; reached: string | null };
    if (after.reached !== boxId) this.x.fail(`the click on the box ${boxId} at ${Math.round(now.x)},${Math.round(now.y)} reached ${after.reached ?? "nothing in the card's page"} (the page was ${now.high} high when it was measured, ${await pageHigh()} now)`);
    return after.ticked === true;
  }

  /** The card's boxes as its page draws them now, each with whether it is ticked. */
  async boxes(cardId: string): Promise<Record<string, boolean>> {
    const doc = await this.cardFrame(cardId);
    return (await this.cdp.evaluate(doc.session, "Object.fromEntries([...document.querySelectorAll('.kid input')].map((i) => [i.dataset.id, i.checked]))").catch(() => ({}))) as Record<string, boolean>;
  }

  /** Presses the card's Approve in MOSS's window for real: the pointer comes in, the page's own gate says ready (its
   *  visibility reading, its second), then a trusted click; MOSS's main process judges and signs. What MOSS logged.
   *  A person who is told "Not ready yet, press again" (the page's `late`: no reading within its limit; the missed-press notice: the
   *  press reached no sealed page; `no-pointer` / `opening`: it wasn't taking a press yet) presses once more, and so does this: ONE
   *  more press, logged as "landed on retry"; a second miss fails the row. A press refused for cause (`covered`, a refused answer)
   *  is never made again. Every press says how it went (`acceptance: sealed press (MOSS): …`), so the rate stays visible. */
  /** `option`: that answer of the card's own, by its id (the card that asks about an app or the screen has Always allow in view and Allow behind "More options"). */
  async pressApprove(cardId: string, option?: string): Promise<string> {
    const doc = await this.cardFrame(cardId);
    const sel = option !== undefined ? `.seal-button[data-option=${JSON.stringify(option)}]` : ".seal-button[data-kind=approve]:not([data-remember])";
    const tried: string[] = [];
    // A card grows to its own height once its frame draws, and a list that scrolls may move under it: the person waits
    // for it to settle, scrolls the button into view and presses.
    for (let attempt = 0; attempt < 2; attempt++) {
      // The first two height readings can both be the placeholder. A late resize moves the sticky
      // footer below the strip even though the frame's centre still shows. Recheck after the pointer
      // enters and the page is ready, before sending any press into the child frame.
      let lastReading = "button has no visible centre";
      const btn = await this.x.until("Approve steady and fully visible in MOSS", 20_000, async () => {
        const at = await this.cdp.centerOf(doc.session, sel);
        if (!at) return undefined;
        await this.eval(`((id, y) => {
          const f = document.querySelector('iframe[data-card-frame="' + id + '"]');
          if (!f) return;
          let p = f.parentElement;
          while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
          if (!p) return;
          const pr = p.getBoundingClientRect(), fr = f.getBoundingClientRect();
          p.scrollTop += fr.top + y - (pr.top + pr.height / 2);
        })(${JSON.stringify(cardId)}, ${at.y})`);
        await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0 }, doc.session);
        const visible = await this.cdp.evaluate(doc.session, `new Promise(resolve => {
          const button = document.querySelector(${JSON.stringify(sel)});
          if (!button) return resolve("button missing");
          const observer = new IntersectionObserver(entries => {
            // The first cross-process report can precede the parent's
            // occlusion update. Keep observing inside the same one-second
            // bound and require the latest report to meet every condition.
            const entry = entries[entries.length - 1];
            const r = button.getBoundingClientRect();
            const ready = document.body.dataset.ready === "yes";
            const steady = r.left + r.width / 2 === ${at.x} && r.top + r.height / 2 === ${at.y};
            reading = "ready=" + ready + ", steady=" + steady + ", visible=" + entry.isVisible + ", ratio=" + entry.intersectionRatio;
            if (!ready || !steady || entry.isVisible !== true || entry.intersectionRatio !== 1) return;
            observer.disconnect();
            clearTimeout(timer);
            resolve(true);
          }, { trackVisibility: true, delay: 100, threshold: 1 });
          let reading = "no visibility report";
          const timer = setTimeout(() => { observer.disconnect(); resolve(reading); }, 1000);
          observer.observe(button);
        })`);
        if (typeof visible === "string") lastReading = visible;
        return visible === true ? at : undefined;
      }, 250).catch((err: unknown) => { throw new Error(this.x.why(err) + " (" + lastReading + ")"); });
      const from = this.x.readLog(this.log).length;
      await this.cdp.click(doc.session, btn.x, btn.y);
      const said = await this.x.until(`MOSS's answer for the card ${cardId}`, 15_000, () => {
        const text = this.x.readLog(this.log).slice(from);
        if (text.includes(`sealed: answer accepted for ${cardId}`)) return "accepted";
        const word = /sealed: press on \S+: (covered|no-pointer|opening|late)\b/.exec(text.split("\n").filter((l) => l.includes(`press on ${cardId}`)).join("\n"))?.[1];
        if (word !== undefined) return word;
        if (new RegExp(`sealed: a press over ${cardId} [^\\n]*reached no sealed page`).test(text)) return "missed";
        return /sealed: answer refused \([^\n]*/.exec(text)?.[0];
      }, 200);
      if (said === "accepted") {
        console.error(`acceptance: sealed press (MOSS): ${attempt === 0 ? "landed first try" : `landed on retry (the first press said ${tried.join(", ")})`}`);
        return "accepted";
      }
      if (attempt === 0 && (said === "late" || said === "missed" || said === "no-pointer" || said === "opening")) {
        tried.push(said);
        console.error(`acceptance: sealed press (MOSS): the card said press again (${said}); one more press`);
        continue;
      }
      if (said === "covered") {
        // What lay over the button: the main document's topmost element at the button's centre, the app's own press lines and its latest window moves.
        const top = await this.eval<string>(`(() => { const f = document.querySelector('iframe[data-card-frame=${JSON.stringify(cardId)}]'); if (!f) return 'no frame'; const r = f.getBoundingClientRect(); const e = document.elementFromPoint(r.x + ${btn.x}, r.y + ${btn.y}); return (e ? e.tagName + '.' + String(e.className).slice(0, 60) : 'none') + (e === f ? ' (the frame itself)' : ' (not the frame)') + ' window ' + innerWidth + 'x' + innerHeight + ' frame ' + [r.x, r.y, r.width, r.height].map(Math.round).join(','); })()`).catch(() => "unreadable");
        const lines = this.x.readLog(this.log).slice(from).split("\n");
        const press = lines.filter((l) => l.includes(`press on ${cardId}`)).slice(-3).map((l) => l.replace(/^\S+\s+/, "").slice(0, 200)).join(" | ") || "no press line";
        const wins = this.x.readLog(this.log).split("\n").filter((l) => /surface: .*(bounds|sized|summoned|put away|back)|window: .*(bounds|shown|moved)/.test(l)).slice(-6).map((l) => l.replace(/^\S+\s+/, "").slice(0, 120)).join(" | ") || "none";
        this.x.fail(`the press on the card's Approve in MOSS was read as covered (never pressed again)${tried.length > 0 ? `; the press before it said ${tried.join(", ")}` : ""} [the topmost element at Approve's centre: ${top}; the app's press lines: ${press}; its latest window lines: ${wins}]`);
      }
      if (tried.length > 0) this.x.fail(`the card's Approve in MOSS said press again twice (${tried.join(", ")}, then ${said}): ${said}`);
      this.x.fail(`the press on the card's Approve in MOSS: ${said}`);
    }
    return this.x.fail(`the card's Approve in MOSS was not answered at 2 presses (${tried.join(", ")})`);
  }
}

async function records(c: MossClient): Promise<RecordView[]> {
  return (await c.request<{ bots: RecordView[] }>("bot.records", {})).bots;
}

async function alpha(c: MossClient): Promise<RecordView> {
  const a = (await records(c)).find((b) => b.id === "alpha");
  if (a === undefined) throw new Error("bot.records lists no default bot (alpha)");
  return a;
}

async function pending(c: MossClient): Promise<CardSeen[]> {
  return (await c.request<{ cards: CardSeen[] }>("card.list", {})).cards;
}

async function placementOf(c: MossClient, id: string): Promise<Placement | undefined> {
  const r = await c.request<{ placements: { card: string; place: Placement }[] }>("card.placement", { ids: [id] });
  return r.placements.find((p) => p.card === id)?.place;
}

const placeWords = (p: Placement | undefined) => (p === undefined ? "unplaced" : p.kind === "conversation" || p.kind === "strip" ? `${p.kind} of ${p.program}/${p.window}` : p.kind);

/** A new pending card (not in `before`), as the engine lists it. */
async function newCard(s: UnitState, before: ReadonlySet<string>, what: string, match: (c: CardSeen) => boolean = () => true, ms = 90_000): Promise<CardSeen> {
  return s.x.until(what, ms, async () => (await pending(s.c)).find((k) => !before.has(k.id) && match(k)), 300);
}

async function cardIds(c: MossClient): Promise<Set<string>> {
  return new Set((await pending(c)).map((k) => k.id));
}

/** Opens a bot's conversation in MOSS (its row in the list) and waits until it is the one shown. */
/** A bot's own settings, as the person opens them: its row in the list, then the settings button at the top of its conversation
 *  (Settings holds no bots; the panel is the bot's). */
/** A bot's panel, its look or Settings left open by an earlier row is closed first: they cover the window, as a dialog does. So is the strip on the
 *  right: while it stands open the bots are away. */
async function closeDialogs(s: UnitState): Promise<void> {
  await s.w.eval<boolean>("(() => { const b = document.querySelector('[data-bot-panel-close]') || document.querySelector('.settings-layer .cl-settings__close') || document.querySelector('.bot-look .finder__done'); if (b) b.click(); return true; })()").catch(() => false);
  // The Library fills the window and lies over the button that closes the strip: it is left by its own cross first.
  if (await s.w.eval<boolean>(`!!document.querySelector('${LIBRARY_CLOSE}')`).catch(() => false)) {
    await s.w.click(LIBRARY_CLOSE);
    await s.w.waitFor("the chat back in the Library's place", `!document.querySelector('${LIBRARY_CLOSE}')`, 10_000);
  }
  if (await s.w.eval<boolean>(`!!document.querySelector('${SIDE_CLOSE}')`).catch(() => false)) {
    await s.w.click(SIDE_CLOSE);
    await s.w.waitFor("the bots back in the place of the strip on the right", `!document.querySelector('${SIDE_CLOSE}') && document.querySelector(".side")?.inert !== false`, 10_000);
  }
}
const SIDE_OPEN = 'button[aria-label="Open the sidebar"]', SIDE_CLOSE = 'button[aria-label="Close the sidebar"]', LIBRARY_CLOSE = 'button[aria-label="Close the library"]';

/** One entry of the strip on the right of the open conversation ("Screen", "Library", "Routines", …), as the person opens it. */
async function openSide(s: UnitState, entry: string): Promise<void> {
  if (await s.w.eval<boolean>(`!!document.querySelector('${SIDE_OPEN}')`)) await s.w.click(SIDE_OPEN);
  const at = `.side__rail button[aria-label="${entry}"]`;
  await s.w.waitFor("the strip on the right", `document.querySelector(".side")?.inert === false && !!document.querySelector(${JSON.stringify(at)})`, 20_000);
  if (!(await s.w.eval<boolean>(`document.querySelector(${JSON.stringify(at)})?.getAttribute("aria-pressed") === "true"`))) await s.w.click(at);
  // The Screen page says whose screen it is ("MOSS's screen"); every other page has its sign's name.
  const title = `document.querySelector(".side__page h2, .library-page h1")?.textContent`;
  await s.w.waitFor(`${entry} open in the strip`, entry === "Screen" ? `${title}?.endsWith("'s screen") === true` : `${title} === ${JSON.stringify(entry)}`, 20_000);
}

async function openBotPanel(s: UnitState, id: string): Promise<void> {
  await closeDialogs(s);
  await s.w.click(`[data-bot-row=${JSON.stringify(id)}]`);
  // Windows and Linux put the sidebar button in the window bar, outside the conversation.
  await s.w.waitFor("the bot's conversation open", `document.querySelector('[data-bot-row][aria-current="true"]')?.getAttribute("data-bot-row") === ${JSON.stringify(id)}
    && !!document.querySelector('main.conversation:not([hidden])')
    && !!document.querySelector('.conversation__actions ${SIDE_OPEN}[aria-expanded="false"]')`, 20_000);
  // Its settings are the last of the strip's signs.
  await s.w.click(SIDE_OPEN);
  await s.w.waitFor("the strip on the right", `document.querySelector(".side")?.inert === false`, 20_000);
  await s.w.click(".side__rail .side__last");
  await s.w.waitFor("the bot's own settings panel", `!!document.querySelector(${JSON.stringify(`[data-bot-panel="${id}"] [data-bot-page="${id}"]`)})`, 20_000);
}

/** A bot's look and its name, a page of their own: a press on its name over its conversation. */
async function openLook(s: UnitState, id: string): Promise<void> {
  await closeDialogs(s);
  await s.w.click(`[data-bot-row=${JSON.stringify(id)}]`);
  await s.w.click("main.conversation .conversation__capsule");
  await s.w.waitFor("the bot's look", `!!document.querySelector(${JSON.stringify(`[data-bot-look="${id}"] .bot-look__name`)})`, 20_000);
}

/** One tab of a bot's open panel (`model`, `instructions`, `memory`, `archive`, …), as the person opens it: a press on the tab. */
async function botPanelTab(s: UnitState, id: string, tab: string): Promise<void> {
  await s.w.click(`[data-bot-panel=${JSON.stringify(id)}] [role=tab][data-section=${JSON.stringify(tab)}]`);
  await s.w.waitFor(`the panel's ${tab} tab`, `!!document.querySelector(${JSON.stringify(`[data-bot-page="${id}"][data-bot-tab="${tab}"]`)})`, 20_000);
}

async function openBot(s: UnitState, id: string, name: string): Promise<void> {
  await closeDialogs(s);
  await s.w.click(`[data-bot-row=${JSON.stringify(id)}]`);
  await s.w.waitFor(`${name}'s conversation open in MOSS`, `!!document.querySelector(${JSON.stringify(`main.conversation[aria-label="${name}'s conversation"]`)})`);
}

/** Types a message in the shown conversation's composer and presses Send, as the person does. */
/** Sends as a person does. It went once the message box is empty; or, where a card her turn raised has already taken the box's place, once the message stands in
 *  the conversation. */
async function sendInMoss(s: UnitState, name: string, text: string): Promise<void> {
  await closeDialogs(s);
  const mine = `[...document.querySelectorAll('.messages [data-bubble=user]')].filter((b) => b.textContent.includes(${JSON.stringify(text)})).length`;
  const before = await s.w.eval<number>(mine);
  const field = `textarea[aria-label="Message ${name}"]`;
  await s.w.type(field, text);
  await s.w.click("button.send");
  await s.w.waitFor("the message sent", `(() => { const e = document.querySelector(${JSON.stringify(field)}); return e !== null ? e.value === "" : document.querySelector(".composer__box [data-card]") !== null && ${mine} > ${before}; })()`, 15_000)
    .catch(async () => s.x.fail(`MOSS didn't send: ${await s.w.eval<string>("document.querySelector('.composer__why')?.textContent ?? 'no reason shown'")}`));
}

/** A bot bubble holding `text`, drawn in the shown conversation. */
async function botSaid(s: UnitState, text: string, ms = 120_000): Promise<string> {
  return s.w.waitFor(`a reply holding "${text.slice(0, 40)}" drawn in MOSS`, `[...document.querySelectorAll('.bubble--bot')].map((b) => b.textContent).find((t) => t.includes(${JSON.stringify(text)})) ?? null`, ms);
}

/** A turn the person starts in MOSS: the message sent from the composer, every card the turn raises for that session
 *  approved with a real press where MOSS draws it, until a new reply holding `reply` is drawn. The cards' kinds. */
async function turnInMoss(s: UnitState, name: string, session: string, text: string, reply: string, ms = 150_000): Promise<{ said: string; cards: string[] }> {
  const before = await cardIds(s.c);
  // The dots while a turn finishes also wear bubble--bot. Only messages
  // carry data-bubble, and a disappearing status line must not move this cursor.
  const from = await s.w.eval<number>("document.querySelectorAll('.messages [data-bubble=bot]').length");
  await sendInMoss(s, name, text);
  const cards: string[] = [];
  const seen = new Set<string>();
  const said = await s.x.until(`${name}'s reply holding "${reply.slice(0, 30)}" after "${text.slice(0, 30)}"`, ms, async () => {
    for (const k of await pending(s.c)) {
      if (before.has(k.id) || seen.has(k.id) || k.session !== session) continue;
      seen.add(k.id);
      await s.w.pressApprove(k.id);
      cards.push(k.kind);
    }
    const texts = await s.w.eval<string[]>(`[...document.querySelectorAll('.messages [data-bubble=bot]')].slice(${from}).map((b) => b.textContent)`);
    return texts.find((t) => t.includes(reply));
  }, 500);
  return { said, cards };
}

const tag = (what: string) => `ACCEPTANCE-TAG-MOSS${what.toUpperCase()}${randomBytes(3).toString("hex").toUpperCase()}`;

// ── the rows ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function listRow(s: UnitState): Promise<string> {
  const a = await s.x.until("the default bot as a record (bot.records)", 60_000, async () => (await records(s.c).catch(() => [])).find((b) => b.id === "alpha"), 500);
  // The unit's home is its own fresh one (`mossRun(true)`), made by this engine: no plugin bot was ever in it, so
  // Alpha is the default bot (`default`); only a home that had the old plugin Alpha gets her by the move (`move`).
  if (a.madeBy.kind !== "default") s.x.fail(`Alpha's record says it was made by ${JSON.stringify(a.madeBy)}, not by default (a home this engine made, with no plugin bot in it)`);
  // The default bot's record pins her face: the whole tile, the kit's coral, round eyes (the owner's ruling of 2026-11-20),
  // and the temper her name gives, stored as her own (every bot's look is kept in its record).
  const pins = { shape: a.face?.shape, color: a.face?.color, eyes: a.face?.eyes };
  if (JSON.stringify(pins) !== JSON.stringify({ shape: "tile", color: "coral", eyes: "round" }) || typeof a.face?.temper !== "string") s.x.fail(`MOSS's record pins ${JSON.stringify(a.face)}, not the tile, coral, round eyes with a temper`);
  if (nameOf(a.name) !== "MOSS") s.x.fail(`the default bot is named "${nameOf(a.name)}", not MOSS`);
  const row = await s.w.waitFor<{ name: string; mood: string; face: boolean; traits: string; n: number }>("MOSS's row in MOSS's list", `(() => {
    const r = document.querySelector('[data-bot-row="alpha"]');
    if (!r) return null;
    return { name: r.querySelector('.row__name')?.textContent ?? '', mood: r.querySelector('.mood, .row__line')?.textContent ?? '', face: !!r.querySelector('canvas, svg, [data-face]'), traits: ['data-pin-shape', 'data-pin-color', 'data-pin-eyes'].map((k) => r.querySelector('[data-face]')?.getAttribute(k) ?? '').join(','), n: document.querySelectorAll('[data-bot-row]').length };
  })()`, 60_000);
  if (row.name !== nameOf(a.name)) s.x.fail(`MOSS's row is named "${row.name}", not "${nameOf(a.name)}"`);
  if (!row.face) s.x.fail("MOSS's row draws no face");
  if (row.traits !== "tile,coral,round") s.x.fail(`MOSS's face element carries "${row.traits}", not the pinned tile,coral,round`);
  if (!/Idle|Listening|Thinking|Working|Needs you|Stuck|Done|Asleep/.test(row.mood)) s.x.fail(`Alpha's row says no mood in words: "${row.mood}"`);
  const all = await records(s.c);
  if (row.n !== all.length) s.x.fail(`MOSS lists ${row.n} bot(s), the engine has ${all.length} record(s)`);
  const shows = await s.w.waitFor<string>("MOSS's conversation open by itself", `document.querySelector('main.conversation')?.getAttribute('aria-label') ?? null`);
  if (shows !== `${nameOf(a.name)}'s conversation`) s.x.fail(`MOSS opened "${shows}", not MOSS's conversation`);
  return `bot.records: ${all.map((b) => `${b.id} (made by ${b.madeBy.kind})`).join(", ")}; MOSS lists ${row.n}: MOSS with her face and "${row.mood.trim().slice(0, 40)}", her conversation open by itself`;
}

async function messageRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const t = tag("MSG");
  const text = `hello Alpha <b>bold?</b> ${t}`;
  await sendInMoss(s, "MOSS", text);
  const said = await botSaid(s, `ACCEPTANCE-REPLY-OK ${t}`);
  const mine = await s.w.eval<{ text: string; html: boolean } | null>(`(() => { const b = [...document.querySelectorAll('.bubble--user')].find((x) => x.textContent.includes(${JSON.stringify(t)})); return b ? { text: b.textContent, html: b.querySelector('b') !== null } : null; })()`);
  if (mine === null) s.x.fail("the person's own message isn't drawn in her conversation");
  if (mine!.html || !mine!.text.includes("<b>bold?</b>")) s.x.fail(`the message's markup was drawn as markup, not text: ${JSON.stringify(mine)}`);
  const page = await s.c.request<{ session: string; events: { type: string; text?: string }[] }>("bot.conversation", { id: "alpha", limit: 200 });
  if (page.session !== a.mainSession) s.x.fail(`bot.conversation is session ${page.session}, not her record's main session ${a.mainSession}`);
  if (!page.events.some((e) => e.type === "user_message" && (e.text ?? "").includes(t))) s.x.fail("the message isn't in her conversation's events");
  if (!page.events.some((e) => e.type === "assistant_message" && (e.text ?? "").includes(t))) s.x.fail("her reply isn't in her conversation's events");
  const copied = await copyFromMenu(s, t);
  return `sent from MOSS's composer (a click on Send), in her main session ${a.mainSession}; her reply "${said.slice(0, 60)}" drawn; the message's <b> drawn as text; ${copied}`;
}

/** Her reply's Copy, in the menu a right click on it opens. Whether the text was written is asked of the write itself
 *  (reading the clipboard stays refused, to this walk too). */
async function copyFromMenu(s: UnitState, holds: string): Promise<string> {
  await s.w.eval("(() => { window.__walkWrote = []; const real = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = (t) => { const p = real(t); p.then(() => window.__walkWrote.push('written: ' + t), (e) => window.__walkWrote.push('refused: ' + String(e))); return p; }; return true; })()");
  // data-live marks an arriving message even after it has finished. Use the actual hit on the
  // visible reply after layout has settled, including when a second conversation is mounted.
  const at = await s.w.waitFor<{ x: number; y: number }>("her reply's place", `(() => {
    const b = [...document.querySelectorAll('main.conversation:not([hidden]) .messages:not([inert]) [data-message] .bubble--bot')].find((x) => x.getClientRects().length && x.textContent.includes(${JSON.stringify(holds)}));
    if (!b) return null;
    b.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = b.getBoundingClientRect(), y = r.top + r.height / 2;
    const x = [0.5, 0.25, 0.75].map(f => r.left + r.width * f).find(x => b.contains(document.elementFromPoint(x, y)));
    if (x === undefined) return null;
    const was = window.__walkBubble;
    window.__walkBubble = { x, y };
    return was && Math.abs(was.x - x) < 1 && Math.abs(was.y - y) < 1 ? { x, y } : null;
  })()`);
  const main = await s.w.main();
  await s.w.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }, main);
  for (const type of ["mousePressed", "mouseReleased"]) await s.w.cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "right", buttons: type === "mousePressed" ? 2 : 0, clickCount: 1 }, main);
  await s.w.click(".held:popover-open .held__menu [role=menuitem]", "Copy");
  const wrote = await s.w.waitFor<string>("what her reply's Copy wrote", "window.__walkWrote[0] ?? null", 15_000);
  if (!wrote.startsWith("written") || !wrote.includes(holds)) s.x.fail(`her reply's Copy wrote nothing: ${wrote.slice(0, 200)}`);
  return "her reply's Copy, from its menu, wrote its words";
}

/** The card's Approve option. */
function approveOf(card: CardSeen): string {
  const o = card.options.find((x) => x.kind === "approve" && x.remember !== "always") ?? card.options.find((x) => x.kind === "approve");
  if (o === undefined) throw new Error(`the ${card.kind} card has no Approve`);
  return o.id;
}

/** MOSS's own answer key, from the run's kept file (pkcs8 DER, base64). */
function mossKey(file: string) {
  if (!existsSync(file)) throw new Error("MOSS kept no answer key in the run's file (MOSS_TEST_ANSWER_KEY)");
  return createPrivateKey({ key: Buffer.from(readFileSync(file, "utf8").trim(), "base64"), format: "der", type: "pkcs8" });
}

async function cardRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const before = await cardIds(s.c);
  const doneBefore = (await s.c.request<{ events: { type: string; text?: string }[] }>("bot.conversation", { id: "alpha", limit: 200 })).events
    .filter((e) => e.type === "assistant_message" && (e.text ?? "").startsWith("ACCEPTANCE-DONE")).length;
  await sendInMoss(s, "MOSS", "ACCEPTANCE-WRITE");
  const card = await newCard(s, before, "the Write's approval card", (k) => k.session === a.mainSession);
  const place = await s.x.until("the router's place for the card", 20_000, async () => {
    const p = await placementOf(s.c, card.id);
    return p?.kind === "conversation" ? p : undefined;
  }, 300).catch(async () => s.x.fail(`the router placed the card ${placeWords(await placementOf(s.c, card.id))}, not in MOSS's conversation in MOSS`));
  if (place.kind !== "conversation" || place.program !== "moss" || place.window !== "main") s.x.fail(`the card is placed ${placeWords(place)}, not in MOSS's window`);
  const frame = await s.w.cardFrame(card.id);
  const inConversation = await s.w.eval<boolean>(`!!document.querySelector('main.conversation .composer__box [data-card=${JSON.stringify(card.id)}] iframe')`);
  if (!inConversation) s.x.fail("MOSS drew the card, but not in the message box of her conversation");
  const option = approveOf(card);

  // 1. No press of the person's: the frame's own script answers (and says its button was seen); MOSS refuses it.
  const logFrom = s.x.readLog(s.appLog).length;
  const scripted = await s.w.cdp.evaluate(frame.session, `(async () => { try { window.mossSealed.fresh(true, 5); return JSON.stringify(await window.mossSealed.answer(${JSON.stringify(option)})); } catch (e) { return 'threw ' + e.message; } })()`);
  const refusedLine = await s.x.until("MOSS's refusal of the answer with no press", 10_000, () => /sealed: answer refused \([^\n]*/.exec(s.x.readLog(s.appLog).slice(logFrom))?.[0], 200)
    .catch(() => s.x.fail(`MOSS logged no refusal for the scripted answer (it returned ${String(scripted).slice(0, 120)})`));
  if (!/no press/.test(refusedLine)) s.x.fail(`MOSS refused the scripted answer, but not for want of a press: ${refusedLine}`);
  if (!(await cardIds(s.c)).has(card.id)) s.x.fail("the card was answered by the scripted answer");
  // The person reads why beside the card, in plain words.
  const saidBeside = await s.w.waitFor<string>("the refusal's words beside the card", `document.querySelector(${JSON.stringify(`[data-card="${card.id}"] [data-card-said]`)})?.textContent ?? null`, 10_000);

  // 2. Signed as MOSS Code: MOSS's own key over MOSS Code's signing input, sent on a MOSS connection (the run's own):
  //    the engine refuses it, and the card waits on. (MOSS Code's own connection and key: the last row.)
  const key = mossKey(s.keyFile);
  const at = Date.now();
  const signature = sign(null, Buffer.from(programCardAnswerSigningInput({ program: "code", id: card.id, hash: card.hash, option, at })), key).toString("base64");
  const proof = { via: "device", device: s.device, at, signature, program: "code" };
  const asCode = await s.c.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option, proof });
  if (asCode.accepted) s.x.fail("the engine took an answer signed as MOSS Code for a card MOSS draws");
  if (!(await cardIds(s.c)).has(card.id)) s.x.fail("the card was answered by an answer signed as MOSS Code");

  // 3. The real press, in her conversation.
  await s.w.pressApprove(card.id);
  await s.x.until("the card answered", 15_000, async () => ((await cardIds(s.c)).has(card.id) ? undefined : true), 300);
  // The overlap check ran for the press (the OS's window list read, MOSS's own windows only in a headless run).
  const overlap = /overlap: the OS window list (read|wasn't read) for a press \([^)\n]*\)/.exec(s.x.readLog(s.appLog))?.[0];
  if (process.platform === "darwin" && (overlap === undefined || !overlap.includes("list read"))) s.x.fail(`the overlap check didn't read the OS's window list for the press: ${overlap ?? "MOSS said nothing of it"}`);
  // MOSS's key is the one the engine holds for the `moss` program on this device.
  const pub = Buffer.from(createPublicKeyRaw(key)).toString("base64");
  const keys = readFileSync(join(s.x.home, "devices", "program-keys.json"), "utf8");
  const table = JSON.parse(keys) as { keys: Record<string, Partial<Record<string, { publicKey: string }>>> };
  if (table.keys[s.device]?.moss?.publicKey !== pub) s.x.fail("the engine's moss key for this device isn't MOSS's own key");
  // The reply of THIS Write's turn, not an earlier one (the stop row's turn left a DONE in the same conversation), and
  // her session idle: the next row sends its message while MOSS is behind, and a message sent into a turn still running
  // under load is held behind it, so it would not be the card-raising turn that row measures.
  const landed = await s.x.until("the Write to land after the approval", 60_000, async () => {
    const page = await s.c.request<{ events: { type: string; text?: string }[] }>("bot.conversation", { id: "alpha", limit: 200 });
    const done = page.events.filter((e) => e.type === "assistant_message" && (e.text ?? "").startsWith("ACCEPTANCE-DONE")).length;
    if (done <= doneBefore) return undefined;
    const v = await s.c.request<{ session: { status: string } }>("session.get", { id: a.mainSession }).catch(() => undefined);
    return v !== undefined && ["idle", "ready"].includes(v.session.status) ? true : undefined;
  }, 500);
  return `the ${card.kind} card placed ${placeWords(place)} and drawn in her conversation; the frame's own script answering with no press: MOSS refused it (${refusedLine.replace(/^sealed: answer refused /, "").slice(0, 80)}) and said "${saidBeside.slice(0, 60)}" beside the card; signed as MOSS Code with MOSS's key: refused (${asCode.reason ?? "no reason"}); a real press on Approve accepted (${overlap?.replace(/^overlap: /, "") ?? "no overlap check off macOS"}), MOSS's key the engine's moss key for this device${landed ? "; the Write's turn went on and ended" : ""}`;
}

/** A service set up by hand, from her bot's card to its page in Settings. Nothing is asked of Google: no app id is there, and none is given. */
async function setUpRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  await s.w.waitFor("her earlier turn ended (no Stop on the composer)", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 150_000);
  await turnInMoss(s, "MOSS", a.mainSession, callText("Glossary", { load: "Suggest" }), "ACCEPTANCE-DONE");
  const before = await cardIds(s.c);
  await sendInMoss(s, "MOSS", callText("Suggest", { id: "google", why: "read your calendar for tomorrow" }));
  const card = await newCard(s, before, "the card that asks to set Google up", (k) => k.session === a.mainSession && k.kind === "plugin-ok");
  const title = ((card.fields as { title?: { text?: string } } | undefined)?.title?.text) ?? "";
  if (title !== "Set up Google?") s.x.fail(`the card asks "${title}"`);
  await s.w.pressApprove(card.id);
  const page = await s.w.waitFor<string>("Google's page in Settings with its steps", `(() => { const l = document.querySelector("[data-settings-layer]:not([hidden])"); return l?.querySelector("[data-guide]") ? l.innerText : null; })()`, 60_000);
  const missing = ["Before it works", "Client ID", "App id", "App secret", "Turn on"].filter((w) => !page.includes(w));
  if (missing.length > 0) s.x.fail(`the page lacks ${missing.join(", ")}: ${page.replace(/\s+/g, " ").slice(0, 400)}`);
  const { plugin } = await s.c.request<{ plugin: { enabled: boolean } }>("plugin.get", { id: "moss/google" });
  if (plugin.enabled) s.x.fail("the press turned Google on");
  await closeDialogs(s);
  return "her card asked to set Google up; the press opened Google's page in MOSS's Settings with its steps and fields, and Google is still off";
}

/** The raw 32 bytes of an Ed25519 private key's public half. */
function createPublicKeyRaw(key: ReturnType<typeof createPrivateKey>): Uint8Array {
  const der = createPublicKey(key).export({ format: "der", type: "spki" });
  return new Uint8Array(der.subarray(der.length - 32));
}

async function awayRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const from = s.x.readLog(s.appLog).length;
  writeFileSync(s.front, "back");
  try {
    return await awayRowBehind(s, a, from);
  } finally {
    writeFileSync(s.front, "front");
  }
}

async function awayRowBehind(s: UnitState, a: RecordView, from: number): Promise<string> {
  await s.x.until("MOSS's window behind (the test seam)", 10_000, () => (s.x.readLog(s.appLog).slice(from).includes("MOSS's window is not in front") ? true : undefined), 100);
  // Her turn goes on while MOSS is behind: a message from elsewhere (the run's own connection).
  const before = await cardIds(s.c);
  const path = join(s.x.userHome, ".acceptance", `moss-away-${randomBytes(3).toString("hex")}.txt`);
  await s.c.request("session.send", { id: a.mainSession, message: { text: callText("Write", { file_path: path, content: "moss away\n" }), clientMessageId: randomUUID() } }, 30_000);
  const asked = s.x.fake.requests.length;
  const card = await newCard(s, before, "the second Write's approval card", (k) => k.session === a.mainSession).catch(async (err) => {
    // Say where the message got to: whether the model was asked for it, and what the engine says her session is doing.
    const v = await s.c.request<{ session: { status: string } }>("session.get", { id: a.mainSession }).catch(() => undefined);
    const seen = (s.x.fake.requests.slice(asked) as { lastUserText: string }[]).filter((r) => r.lastUserText.includes("moss away")).length;
    s.x.fail(`${err instanceof Error ? err.message : String(err)} (her session: ${v?.session.status ?? "unread"}; requests to the model carrying the message: ${seen} of ${s.x.fake.requests.length - asked})`);
  });
  const away = await s.x.until("the card placed off MOSS's window", 20_000, async () => {
    const p = await placementOf(s.c, card.id);
    return p !== undefined && !((p.kind === "conversation" || p.kind === "strip") && p.program === "moss") ? p : undefined;
  }, 300).catch(async () => s.x.fail(`with MOSS behind, the card is placed ${placeWords(await placementOf(s.c, card.id))}`));
  await sleep(1_000);
  const drawn = await s.w.eval<boolean>(`!!document.querySelector('[data-card=${JSON.stringify(card.id)}]')`);
  if (drawn) s.x.fail(`MOSS drew the card while it was placed ${placeWords(away)}`);
  writeFileSync(s.front, "front");
  const back = await s.x.until("the card placed in her conversation again", 20_000, async () => {
    const p = await placementOf(s.c, card.id);
    return p?.kind === "conversation" && p.program === "moss" ? p : undefined;
  }, 300).catch(async () => s.x.fail(`MOSS in front again, the card is placed ${placeWords(await placementOf(s.c, card.id))}`));
  await s.w.pressApprove(card.id);
  await s.x.until("the card answered", 15_000, async () => ((await cardIds(s.c)).has(card.id) ? undefined : true), 300);
  return `MOSS behind: the card placed ${placeWords(away)} and not drawn in MOSS; MOSS in front: placed ${placeWords(back)}, drawn and pressed there, accepted`;
}

async function panelRow(s: UnitState): Promise<string> {
  // The plugin that publishes a picture, added from a folder behind its OK card, which the router puts in MOSS's strip.
  const before = await cardIds(s.c);
  const folder = join(s.x.root, "plugin-src", "acceptance-feed");
  cpSync(join(import.meta.dir, "fixtures", "acceptance-feed"), folder, { recursive: true });
  const installed = await s.c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  s.feedPlugin = installed.id;
  const ok = await newCard(s, before, "the plugin's OK card", (k) => k.id === installed.card || k.kind === "plugin-ok", 30_000);
  const okPlace = await s.x.until("the OK card placed in MOSS", 20_000, async () => {
    const p = await placementOf(s.c, ok.id);
    return (p?.kind === "strip" || p?.kind === "conversation") && p.program === "moss" ? p : undefined;
  }, 300).catch(async () => s.x.fail(`the plugin's OK card is placed ${placeWords(await placementOf(s.c, ok.id))}, not in MOSS`));
  await s.w.pressApprove(ok.id);
  await s.x.until("the plugin enabled after its OK", 60_000, async () => {
    const st = (await s.c.request<{ plugin?: { state?: string } }>("plugin.get", { id: installed.id }).catch(() => undefined))?.plugin?.state;
    return st === "enabled" || st === "running" ? st : undefined;
  }, 500);
  // Alpha makes a routine and uses the tool that publishes her picture.
  await openBot(s, "alpha", "MOSS");
  const routine = `MOSS panel probe ${randomBytes(2).toString("hex")}`;
  const a = await alpha(s.c);
  const made = await turnInMoss(s, "MOSS", a.mainSession, callText("CreateRoutine", { name: routine, instructions: "ACCEPTANCE-TAG-MOSSROUTINE", schedule: "every 6h", thread: "fork" }), "ACCEPTANCE-DONE");
  const listed = await s.x.until("her routine in routine.list", 30_000, async () => (await s.c.request<{ routines: { id: string; name: string }[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.name === routine), 500);
  s.routine = { id: listed.id, name: routine };
  // A reply can be painted before its turn settles. Show must be a
  // separate turn, with its own reply and tool result.
  await s.x.until("the routine turn to finish before Show", 60_000, async () => {
    const v = await s.c.request<{ session: { status: string } }>("session.get", { id: a.mainSession });
    return ["idle", "ready"].includes(v.session.status) ? true : undefined;
  }, 300);
  const start = s.x.fake.requests.length;
  const showed = await turnInMoss(s, "MOSS", a.mainSession, callText("Show", {}), "ACCEPTANCE-DONE").catch(err => {
    const requests = s.x.fake.requests.slice(start);
    const offered = requests.some(r => r.tools.some(t => t.endsWith("__Show")));
    const published = requests.some(r => r.toolResult?.text.includes("acceptance-feed-pong shown"));
    return s.x.fail(`${s.x.why(err)} (Show offered: ${offered}, publication confirmed: ${published})`);
  });
  if (!s.x.fake.requests.slice(start).some(r => r.toolResult?.text.includes("acceptance-feed-pong shown"))) s.x.fail("Show did not confirm the picture was published");
  await s.x.until("her live picture listed", 60_000, async () => ((await s.c.request<{ pictures: { publisher: string }[] }>("picture.list", { kind: "bots", bot: "alpha" })).pictures.some((p) => p.publisher === installed.id) ? true : undefined), 500);
  // The strip on the right, opened from her conversation's top.
  await openSide(s, "Screen");
  const shown = await s.w.waitFor<{ src: string; from: string; watch: boolean }>("her live picture drawn in the strip on the right", `(() => {
    const img = document.querySelector('.side .screen__view img');
    if (!img || !img.src.startsWith('data:image/')) return null;
    return { src: img.src.slice(0, 30), from: document.querySelector('.side .screen__view')?.getAttribute('aria-label') ?? '', watch: !!document.querySelector('.side [data-watch-only]') };
  })()`, 30_000);
  if (!shown.from.includes("Acceptance Feed")) s.x.fail(`the picture doesn't name its publisher: "${shown.from}"`);
  if (!shown.watch) s.x.fail("the picture isn't watch only");
  const inputs = await s.w.eval<number>("document.querySelectorAll('.side .screen :is(button, input, textarea, select, a, iframe, [tabindex], [contenteditable])').length");
  if (inputs !== 0) s.x.fail(`the picture holds ${inputs} control(s) a person could act through`);
  const from = s.x.readLog(s.appLog).length;
  await s.w.click(".side .screen__view");
  const refused = await s.x.until("MOSS's word that the click reached nothing", 10_000, () => /picture: input refused \(watch only\)[^\n]*/.exec(s.x.readLog(s.appLog).slice(from))?.[0], 200);
  await openSide(s, "Routines");
  const row = await s.w.waitFor<{ name: string; when: string; chip: string }>("her routine in the strip on the right", `(() => {
    const r = [...document.querySelectorAll('.side [data-routine]')].find((x) => x.querySelector('.routine__name')?.textContent === ${JSON.stringify(routine)});
    return r ? { name: r.querySelector('.routine__name').textContent, when: r.querySelector('.routine__when')?.textContent ?? '', chip: r.querySelector('.chip')?.textContent ?? '' } : null;
  })()`, 20_000);
  await closeDialogs(s);
  return `the plugin's OK card placed ${placeWords(okPlace)} and pressed in MOSS; her picture from ${shown.from.replace(/\s+/g, " ").trim().slice(0, 80)} drawn (${shown.src}…), no control in it, a click on it: "${refused.slice(0, 80)}"; her routine "${row.name}" (${row.when.slice(0, 40)}, ${row.chip}) listed (routine ${listed.id}; Routine ${made.cards.length > 0 ? `asked on ${made.cards.join(", ")} card(s), pressed in MOSS` : "asked nothing"}, Show ${showed.cards.length > 0 ? `asked on ${showed.cards.join(", ")} card(s)` : "asked nothing"})`;
}

/** A plugin OK card with three boxes, answered as a person does in MOSS's window: one box unticked by a click, then Approve. The page sends
 *  exactly the two that are ticked; the engine runs the plugin and those two and keeps the third off. (The card.answer path the
 *  other rows use sends the engine's own ticks: this is the one that goes through what the person changed on the page.) */
async function ticksRow(s: UnitState): Promise<string> {
  const before = await cardIds(s.c);
  const folder = join(s.x.root, "plugin-src", "acceptance-ticks");
  cpSync(join(import.meta.dir, "fixtures", "acceptance-ticks"), folder, { recursive: true });
  // When the card's frame came and each height it was given, by the window's own clock.
  await s.w.eval(`void (() => {
    window.__heights = [];
    const note = () => { const f = document.querySelector('iframe[data-card-frame]'); const h = f ? f.style.height : ''; if (window.__heights.at(-1)?.[1] !== h) window.__heights.push([Date.now(), h]); };
    note(); (window.__heightsSeen = new MutationObserver(note)).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  })()`);
  const installed = await s.c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  const ok = await newCard(s, before, "the pack's OK card", (k) => k.id === installed.card || k.kind === "plugin-ok", 30_000);
  const listed = (await s.c.request<{ cards: { id: string; children?: { id: string; label: string | { en: string }; checked: boolean }[] }[] }>("card.list", {})).cards.find((k) => k.id === ok.id);
  const boxes = listed?.children ?? [];
  const ids = ["alpha", "beta", "gamma"].map((n) => `${installed.id}/${n}`);
  if (boxes.length !== 3 || !ids.every((id) => boxes.some((b) => b.id === id && b.checked === true))) s.x.fail(`the pack's OK card has the boxes ${JSON.stringify(boxes)}, not three ticked ones (${ids.join(", ")})`);
  const place = await s.x.until("the OK card placed in MOSS", 20_000, async () => {
    const p = await placementOf(s.c, ok.id);
    return (p?.kind === "strip" || p?.kind === "conversation") && p.program === "moss" ? p : undefined;
  }, 300).catch(async () => s.x.fail(`the pack's OK card is placed ${placeWords(await placementOf(s.c, ok.id))}, not in MOSS`));
  // MOSS draws the three boxes on the card, ticked as the engine sent them.
  const drawn = await s.w.cardFrame(ok.id);
  const shown = await s.x.until("the three boxes drawn on the card", 20_000, async () => {
    const r = (await s.w.cdp.evaluate(drawn.session, "[...document.querySelectorAll('.kid input')].map((i) => i.dataset.id + ':' + i.checked + ':' + i.closest('label').textContent.trim())").catch(() => [])) as string[];
    return r.length === 3 ? r : undefined;
  }, 300);
  const want = ids.map((id) => `${id}:true:Ticks ${id.split("/")[1]}`).sort();
  if (JSON.stringify([...shown].sort()) !== JSON.stringify(want)) s.x.fail(`MOSS drew the boxes ${JSON.stringify(shown)}, not ${JSON.stringify(want)}`);
  // The person unticks the second one, then presses Approve.
  const stillTicked = await s.w.toggleBox(ok.id, `${installed.id}/beta`);
  const times = await s.w.eval<[number, string][]>("(window.__heightsSeen.disconnect(), window.__heights)").catch(() => []);
  const page = (await s.w.cdp.evaluate((await s.w.cardFrame(ok.id)).session, "({ from: Math.round(performance.timeOrigin), drawn: Math.round(performance.timeOrigin + (performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN)) })").catch(() => undefined)) as { from: number; drawn: number } | undefined;
  if (page !== undefined) console.error(`acceptance: MOSS card with boxes: its page first drawn ${page.drawn - page.from} ms after it began; its frame's heights ${times.filter(([, h]) => h !== "").map(([at, h]) => `${h} at ${at - page.from} ms`).join(", ")}`);
  if (stillTicked) s.x.fail("a click on the second box reached it and left it ticked");
  // The person looks at another app and comes back: a plugin they added stays in MOSS's window meanwhile (never on the island), its boxes as they left them.
  const left = Object.fromEntries(ids.map((id) => [id, id !== `${installed.id}/beta`]));
  writeFileSync(s.front, "back");
  try {
    await new Promise((r) => setTimeout(r, 3_000));
    const behind = await placementOf(s.c, ok.id);
    if (behind?.kind !== "strip" && behind?.kind !== "conversation") s.x.fail(`with MOSS behind, a plugin's OK card went ${placeWords(behind)}, not staying in MOSS`);
    if (!(await s.w.eval<boolean>(`document.querySelector('iframe[data-card-frame=${JSON.stringify(ok.id)}]') !== null`))) s.x.fail("with MOSS behind, the card left its window");
  } finally {
    writeFileSync(s.front, "front");
  }
  let again: Record<string, boolean> = {};
  await s.x.until("the three boxes still drawn", 20_000, async () => Object.keys((again = await s.w.boxes(ok.id))).length === 3 || undefined, 300);
  if (!ids.every((id) => again[id] === left[id])) s.x.fail(`MOSS behind and in front again: the card's boxes are ${JSON.stringify(again)}, not as the person left them (${JSON.stringify(left)})`);
  await s.w.pressApprove(ok.id);
  const states = await s.x.until("the plugin and its ticked boxes running, the unticked one off", 60_000, async () => {
    const all = (await s.c.request<{ plugins: { id: string; state: string }[] }>("plugin.list", {})).plugins;
    const of = (id: string) => all.find((p) => p.id === id)?.state;
    const got = { parent: of(installed.id), alpha: of(ids[0]!), beta: of(ids[1]!), gamma: of(ids[2]!) };
    const on = (st: string | undefined) => st === "running" || st === "enabled";
    return on(got.parent) && on(got.alpha) && on(got.gamma) && got.beta === "off" ? got : undefined;
  }, 500).catch(async (err) => {
    const all = (await s.c.request<{ plugins: { id: string; state: string }[] }>("plugin.list", {}).catch(() => ({ plugins: [] }))).plugins.filter((p) => p.id.startsWith(installed.id));
    return s.x.fail(`${s.x.why(err)}: the engine holds ${all.map((p) => `${p.id} ${p.state}`).join(", ") || "nothing"}`);
  });
  return `the OK card placed ${placeWords(place)} with its three boxes drawn ticked; one unticked by a click, still so when MOSS came to the front again, and Approve pressed in MOSS: the engine runs ${installed.id} (${states.parent}), alpha (${states.alpha}) and gamma (${states.gamma}) and keeps beta ${states.beta}`;
}

/** Whether the model may call the tool whose name ends in `tool` in this request: it has it, and not as one held back that nothing in the conversation has loaded. */
function usableIn(r: FakeRequest, tool: string): boolean {
  const name = r.tools.find((n) => n.endsWith(tool));
  if (name === undefined) return false;
  const body = r.body as { tools?: { name?: string; defer_loading?: boolean }[]; messages?: unknown } | undefined;
  if (body?.tools?.find((t) => t.name === name)?.defer_loading !== true) return true;
  return new RegExp(`"type":"tool_reference","(tool_)?name":${JSON.stringify(name)}`).test(JSON.stringify(body.messages ?? []));
}

async function toolsRow(s: UnitState): Promise<string> {
  const plugin = s.feedPlugin;
  if (plugin === undefined) s.x.fail("the panel row added no plugin to set a tool of");
  type Perms = { plugins: { pluginId: string; server: string; tools: { name: string; availability?: string; declared?: string }[] }[] };
  const toolOf = async (): Promise<{ availability?: string; declared?: string } | undefined> => (await s.c.request<Perms>("tool.permissions", {})).plugins.filter((p) => p.pluginId === plugin).flatMap((p) => p.tools).find((t) => t.name === "FeedProbe");
  const was = await toolOf();
  if (was === undefined) s.x.fail("tool.permissions doesn't list the plugin's FeedProbe");
  const feedProbe = `mcp__${(await s.c.request<Perms>("tool.permissions", {})).plugins.find((p) => p.pluginId === plugin && p.tools.some((t) => t.name === "FeedProbe"))!.server}__FeedProbe`;
  // Offered before: a turn's request carries it.
  const asked0 = s.x.fake.requests.length;
  await openBot(s, "alpha", "MOSS");
  const t0 = tag("TOOLA");
  await sendInMoss(s, "MOSS", t0);
  await botSaid(s, `ACCEPTANCE-REPLY-OK ${t0}`);
  const offered = s.x.fake.requests.slice(asked0).some((r) => usableIn(r, "FeedProbe"));
  // The Plugins page: FeedProbe's "Bots get it" set to Off.
  await s.w.click("[data-person]");
  await s.w.click(".list__bottom .nav-item", "Plugins");
  const off = `[data-plugin=${JSON.stringify(plugin)}] [data-tool="FeedProbe"] [data-setting="availability"] [data-value="off"]`;
  await s.w.waitFor("the plugin's FeedProbe row on the Plugins page", `!!document.querySelector(${JSON.stringify(off)})`, 30_000);
  await s.w.click(off);
  const now = await s.x.until("tool.permissions to say FeedProbe is off", 15_000, async () => ((await toolOf())?.availability === "off" ? "off" : undefined), 300)
    .catch(async () => s.x.fail(`after the press on Off, tool.permissions says FeedProbe is ${JSON.stringify(await toolOf())}`));
  const drawnOn = await s.w.waitFor<string>("the page showing Off chosen", `document.querySelector(${JSON.stringify(off)})?.getAttribute('aria-checked') === 'true' ? 'yes' : null`, 10_000);
  // Her next turn can't use it: a tool held back stays in the request marked as not loaded, so what counts is that none has it loaded, and that a call to it is refused.
  await openBot(s, "alpha", "MOSS");
  const asked1 = s.x.fake.requests.length;
  const t1 = tag("TOOLB");
  await sendInMoss(s, "MOSS", t1);
  await botSaid(s, `ACCEPTANCE-REPLY-OK ${t1}`);
  const after = s.x.fake.requests.slice(asked1);
  if (after.length === 0) s.x.fail("her turn after the change reached no model");
  if (after.some((r) => usableIn(r, "FeedProbe"))) s.x.fail("her turn after the change could still use FeedProbe");
  const asked2 = s.x.fake.requests.length;
  await sendInMoss(s, "MOSS", `ACCEPTANCE-FORCE ${feedProbe} {}`);
  const refused = await s.x.until("the answer to her call of FeedProbe while it is off", 60_000, () => s.x.fake.requests.slice(asked2).find((r) => r.toolResult !== undefined)?.toolResult, 300);
  if (!refused.isError || refused.text.includes("acceptance-feed-pong")) s.x.fail(`her call of FeedProbe while it is off wasn't refused: ${refused.text.slice(0, 200)}`);
  await botSaid(s, "ACCEPTANCE-DONE");
  return `FeedProbe was ${was!.availability ?? was!.declared ?? "?"} and ${offered ? "offered" : "not offered (deferred)"} in her turn; Off pressed on MOSS's Plugins page (drawn chosen: ${drawnOn}): tool.permissions says ${now}, her next turn (${after.length} request(s)) didn't have it loaded, and her call of it was refused ("${refused.text.slice(0, 80)}")`;
}

async function instructionsRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  const rule = instructionsEditRule({ kind: "user" }, { id: a.id, madeBy: a.madeBy as never });
  if (rule !== "free") s.x.fail(`instructionsEditRule says the person's edit is "${rule}"`);
  const nowText = (await s.c.request<{ text: string }>("bot.instructions.get", { id: "alpha" })).text;
  await openBotPanel(s, "alpha");
  await botPanelTab(s, "alpha", "instructions");
  const field = "[data-instructions-text]";
  const shown = await s.w.waitFor<string>("her instructions shown in Settings", `(() => { const e = document.querySelector(${JSON.stringify(field)}); return e && !e.disabled ? JSON.stringify(e.value) : null; })()`, 30_000);
  if (JSON.parse(shown) !== nowText) s.x.fail(`Settings shows instructions that aren't the file's (${JSON.parse(shown).length} characters shown, ${nowText.length} in the file)`);
  const t = tag("INSTR");
  const next = `${nowText}\n\nWhen asked, say ${t}.`;
  const before = await cardIds(s.c);
  await s.w.type(field, next);
  await s.w.click(".ma2-bot [data-settings=instructions] .text-button--solid", "Save instructions");
  await s.w.waitFor("Settings saying the instructions are saved", `[...document.querySelectorAll('.add__note')].some((n) => n.textContent.includes('Instructions saved.'))`, 15_000)
    .catch(async () => s.x.fail(`Settings didn't save: ${await s.w.eval<string>("[...document.querySelectorAll('.bot-look [role=alert]')].map((n) => n.textContent).join(' | ') || 'nothing said'")}`));
  const stored = (await s.c.request<{ text: string }>("bot.instructions.get", { id: "alpha" })).text;
  if (stored !== next) s.x.fail(`bot.instructions.get after the save isn't the edited text (${stored.length} characters, ${next.length} typed)`);
  const raised = [...await cardIds(s.c)].filter((id) => !before.has(id));
  if (raised.length > 0) s.x.fail(`the person's own edit raised ${raised.length} card(s)`);
  // Her next turn is given them.
  const asked = s.x.fake.requests.length;
  await s.c.request("session.send", { id: a.mainSession, message: { text: tag("AFTER"), clientMessageId: randomUUID() } }, 30_000);
  await s.x.until("her next turn to reach the model", 60_000, () => (s.x.fake.requests.length > asked ? true : undefined), 300);
  const given = s.x.fake.requests.slice(asked).some((r) => JSON.stringify((r.body as { system?: unknown } | undefined)?.system ?? "").includes(t));
  if (!given) s.x.fail("her next turn's request doesn't carry the edited instructions");
  return `the person's edit is ${rule} (instructionsEditRule); Settings showed her ${nowText.length}-character instructions as they are, the edit was typed in place and saved with no card; bot.instructions.get has it, and her next turn was given it`;
}

async function makeRow(s: UnitState): Promise<string> {
  // The person's: the list's +, a name, one of the models the person has set up (Alpha's: the run's key is that
  // model's plugin's), Make.
  const name = `Nova${randomBytes(2).toString("hex")}`;
  await closeDialogs(s);
  await s.w.click(`button[aria-label="New bot"]`);
  await s.w.type(`input[aria-label="The new bot's name"]`, name);
  const want = (await alpha(s.c)).model;
  const offered = await s.w.waitFor<string[]>("the + flow's models", `(() => { const e = document.querySelector('[data-new-bot-model]'); return e && e.options.length > 0 ? [...e.options].map((o) => o.value) : null; })()`, 20_000)
    .catch(async () => s.x.fail(`the + flow offers no model: ${await s.w.eval<string>("document.querySelector('[data-new-bot-no-model]')?.textContent ?? 'nothing said'")}`));
  const model = want !== undefined && offered.includes(want) ? want : want === undefined ? offered[0]! : s.x.fail(`the + flow doesn't offer Alpha's model ${want} (it offers ${offered.join(", ")})`);
  await s.w.eval(`(() => { const e = document.querySelector('[data-new-bot-model]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${JSON.stringify(model)}); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await s.w.click("[data-make-bot]", "Make");
  await s.w.waitFor(`${name}'s conversation open`, `document.querySelector('main.conversation')?.getAttribute('aria-label') === ${JSON.stringify(`${name}'s conversation`)}`, 30_000)
    .catch(async () => s.x.fail(`MOSS didn't open the new bot: ${await s.w.eval<string>("document.querySelector('.new-bot__why')?.textContent ?? 'nothing said'")}`));
  const made = await s.x.until(`${name} as a record`, 15_000, async () => (await records(s.c)).find((b) => nameOf(b.name) === name), 300);
  if (made.madeBy.kind !== "user") s.x.fail(`${name}'s record says it was made by ${JSON.stringify(made.madeBy)}`);
  if (made.model !== model) s.x.fail(`${name}'s record is on ${made.model ?? "the default model"}, not ${model}, chosen in the + flow`);
  s.made = made.id;
  const picked = `${model}, chosen in the + flow (offered: ${offered.join(", ")})`;
  const t = tag("NOVA");
  await sendInMoss(s, name, t);
  await botSaid(s, `ACCEPTANCE-REPLY-OK ${t}`);
  // The bot's: MakeBot, behind the person's card in MOSS.
  const child = `Scout${randomBytes(2).toString("hex")}`;
  const before = await cardIds(s.c);
  await sendInMoss(s, name, callText("MakeBot", { name: child, instructions: `You are ${child}, made by ${name}.` }));
  const card = await newCard(s, before, "MakeBot's card", (k) => k.session === made.mainSession || k.bot === made.id, 120_000);
  const frame = await s.w.cardFrame(card.id);
  // The frame's document is there before its words are drawn (the flake of run 44172818738: "" read at once): wait for them.
  let text = "";
  await s.x.until(`MakeBot's card naming ${name}`, 20_000, async () => {
    text = String(await s.w.cdp.evaluate(frame.session, "document.body ? document.body.innerText : ''").catch(() => ""));
    return text.includes(name) ? true : undefined;
  }, 250).catch(() => s.x.fail(`MakeBot's card doesn't name the maker ${name}: "${text.replace(/\s+/g, " ").slice(0, 200)}"`));
  if (!text.includes(child)) s.x.fail(`MakeBot's card doesn't name the new bot ${child}`);
  await s.w.pressApprove(card.id);
  const kid = await s.x.until(`${child} as a record`, 60_000, async () => (await records(s.c)).find((b) => nameOf(b.name) === child), 500);
  if (kid.madeBy.kind !== "bot" || kid.madeBy.id !== made.id) s.x.fail(`${child} says it was made by ${JSON.stringify(kid.madeBy)}, not ${made.id}`);
  await s.w.waitFor(`${child} in MOSS's list`, `!!document.querySelector(${JSON.stringify(`[data-bot-row="${kid.id}"]`)})`, 20_000);
  return `${name} made from the list's + (madeBy user), on ${picked}, its conversation opened and answered; its MakeBot raised a ${card.kind} card in MOSS naming ${name} and ${child}, pressed; ${child} listed, made by ${made.id}`;
}

/** What a person has begun on a bot's questions, while they look at another bot and the Plugins page (BotQuestionCard.tsx). */
async function questionKeptRow(s: UnitState): Promise<string> {
  try {
    return await questionKeptParts(s);
  } catch (err) {
    // What this row left half done would go into the next ones: the words out of the box (they'd be sent with the next message), and no question open.
    await openBot(s, "alpha", "MOSS").catch(() => undefined);
    await s.w.eval(`(() => { const e = document.querySelector('textarea[aria-label="Message MOSS"]'); if (e) { e.focus(); e.select(); document.execCommand('delete'); } })()`).catch(() => undefined);
    const a = await alpha(s.c), log = (await s.c.request<{ events: Record<string, unknown>[] }>("bot.conversation", { id: "alpha", limit: 400 }).catch(() => ({ events: [] }))).events;
    for (const e of log.filter((x) => x.type === "question_asked" && !log.some((y) => y.type === "question_resolved" && y.callId === x.callId))) {
      const q = (e.questions as { question: string }[] | undefined) ?? [];
      await s.c.request("session.answer", { id: a.mainSession, callId: e.callId, answers: Object.fromEntries(q.map((x) => [x.question, "Never mind"])) }, 30_000).catch(() => undefined);
    }
    throw err;
  }
}

async function questionKeptParts(s: UnitState): Promise<string> {
  const a = await alpha(s.c), other = (await records(s.c)).find((b) => b.id === s.made) ?? s.x.fail("the make row made no bot to go to");
  const PARTS = ["Search", "Orders", "Receipts"], box = `textarea[aria-label="Message MOSS"]`;
  const events = async () => (await s.c.request<{ events: Record<string, unknown>[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;
  const quiet = (what: string) => s.w.waitFor(what, `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 150_000);
  /** The card of the question with `mark`: how it stands, the choices picked in it, and whether one can still be pressed. */
  const cardOf = (mark: string) => s.w.eval<{ state: string; picked: string[]; open: boolean } | null>(`(() => { const q = [...document.querySelectorAll('.messages [data-question]')].find((e) => e.textContent.includes(${JSON.stringify(mark)})); return q === undefined ? null : {
    state: q.dataset.questionState, picked: [...q.querySelectorAll('.ask__option')].filter((o) => (o.getAttribute('aria-checked') ?? o.getAttribute('aria-pressed')) === 'true').map((o) => o.querySelector('bdi').textContent), open: q.querySelector('.ask__option:not(:disabled)') !== null }; })()`);
  const holds = async (what: string, mark: string, state: string, picked: readonly string[]): Promise<void> => {
    await s.x.until(what, 30_000, async () => { const c = await cardOf(mark); return c !== null && c.state === state && JSON.stringify(c.picked) === JSON.stringify(picked) && c.open === (state === "pending") ? true : undefined; }, 250)
      .catch(async (err) => s.x.fail(`${s.x.why(err)}: the card is ${JSON.stringify(await cardOf(mark))}, not ${state} with ${JSON.stringify(picked)}`));
  };
  /** The bot asks which parts, and with `second` one thing more; the questions by their words, and the call. */
  const ask = async (mark: string, second = false): Promise<{ parts: string; when: string; callId: string }> => {
    const parts = `Which parts first for ${mark}?`, when = `And when, for ${mark}?`;
    await quiet("her turn before it ended");
    await sendInMoss(s, "MOSS", callText("AskUserQuestion", { questions: [
      { question: parts, header: "Parts", multiSelect: true, options: PARTS.map((label) => ({ label, description: label })) },
      ...(second ? [{ question: when, header: "When", multiSelect: false, options: [{ label: "Today", description: "Now" }, { label: "Tomorrow", description: "Later" }] }] : []),
    ] }));
    await holds("the question in her conversation, waiting", mark, "pending", []);
    await quiet("her turn ended with the question open");
    const asked = (await events()).find((e) => e.type === "question_asked" && JSON.stringify(e.questions).includes(mark)) ?? s.x.fail("the engine's log has no question_asked for it");
    return { parts, when, callId: String(asked.callId) };
  };
  const pick = (label: string) => s.w.click(`.messages [data-question-state=pending] .ask__option`, label);
  const end = (callId: string) => s.x.until("the question's end in the engine's log", 60_000, async () => (await events()).find((e) => e.type === "question_resolved" && e.callId === callId), 300);

  await openBot(s, "alpha", "MOSS");
  // 1. Two choices of the first question and Done, own words for the second; another bot, the Plugins page, and back; Send.
  const one = tag("KEPT"), words = "Whenever the tide is out", first = await ask(one, true);
  await pick("Orders");
  await pick("Search");
  await holds("two choices picked", one, "pending", ["Search", "Orders"]);
  await s.w.click(".messages [data-question-state=pending] .ask__send", "Done");
  await s.w.type(box, words);
  await openBot(s, other.id, nameOf(other.name));
  if (await cardOf(one) !== null) s.x.fail("the other bot's conversation shows this one's question");
  const theirs = await s.w.eval<string>(`document.querySelector('.composer textarea')?.value ?? ''`);
  if (theirs !== "") s.x.fail(`the other bot's message box holds "${theirs}"`);
  await openBot(s, "alpha", "MOSS");
  await holds("the choices as they were left, back from the other bot", one, "pending", ["Search", "Orders"]);
  await s.w.click("[data-person]");
  await s.w.click(".list__bottom .nav-item", "Plugins");
  await s.w.waitFor("the Plugins page in place of the conversation", `document.querySelector(${JSON.stringify(`main.conversation[aria-label="MOSS's conversation"]`)}) === null ? 'there' : null`, 20_000);
  await openBot(s, "alpha", "MOSS");
  await holds("the choices as they were left, back from the Plugins page", one, "pending", ["Search", "Orders"]);
  await s.w.waitFor("the own words in the message box again", `document.querySelector(${JSON.stringify(box)})?.value === ${JSON.stringify(words)} ? 'there' : null`, 20_000);
  const from = s.x.fake.requests.length;
  await s.w.click("button.send");
  const got = await end(first.callId), want = { [first.parts]: "Search, Orders", [first.when]: words };
  const sorted = (o: unknown) => JSON.stringify(Object.entries((o ?? {}) as Record<string, string>).sort());
  if (got.by !== "user" || sorted(got.answers) !== sorted(want)) s.x.fail(`the engine has ${JSON.stringify(got.answers)} by ${String(got.by)}, not ${JSON.stringify(want)}`);
  const told = await s.x.until("the bot's next request with the answers", 120_000, () => s.x.fake.requests.slice(from).find((r) => r.lastUserText.includes("My answers to your questions") && r.lastUserText.includes(one)));
  for (const part of [`chose "Search", "Orders"`, `their own words: ${words}`]) if (!told.lastUserText.includes(part)) s.x.fail(`the bot was told ${JSON.stringify(told.lastUserText.slice(-500))}, without ${part}`);
  await holds("the questions answered in their place", one, "answered", ["Search", "Orders"]);

  // 2. Begun here, answered from another connection of the person's while the other bot is open.
  const two = tag("KEPT"), second = await ask(two);
  await pick("Search");
  await pick("Receipts");
  await holds("two other choices picked", two, "pending", ["Search", "Receipts"]);
  await openBot(s, other.id, nameOf(other.name));
  await s.c.request("session.answer", { id: a.mainSession, callId: second.callId, answers: { [second.parts]: "Orders" } }, 30_000);
  await end(second.callId);
  await openBot(s, "alpha", "MOSS");
  await holds("the question as it was answered from elsewhere", two, "answered", ["Orders"]);

  // 3. The next question begins with nothing.
  const three = tag("KEPT"), third = await ask(three);
  await s.c.request("session.answer", { id: a.mainSession, callId: third.callId, answers: { [third.parts]: "Orders" } }, 30_000);
  await end(third.callId);
  await quiet("her turn after the last answer ended");
  return `two choices and own words stood after another bot and the Plugins page were open, and Send gave the bot ${JSON.stringify(want)}; a question answered from elsewhere stood answered with "Orders" when they came back, with nothing of the two choices begun, and the next one began empty`;
}

async function archiveRow(s: UnitState): Promise<string> {
  const id = s.made;
  if (id === undefined) s.x.fail("the make row made no bot to archive");
  const rec = (await records(s.c)).find((b) => b.id === id);
  if (rec === undefined) s.x.fail(`${id} isn't a record`);
  const name = nameOf(rec!.name);
  const before = (await s.c.request<{ events: { type: string }[] }>("bot.conversation", { id, limit: 200 })).events.length;
  await openBotPanel(s, id!);
  await botPanelTab(s, id!, "archive");
  await s.w.click(`[data-archive-bot=${JSON.stringify(id)}]`);
  await s.w.waitFor(`${name} gone from MOSS's list`, `!document.querySelector(${JSON.stringify(`[data-bot-row="${id}"]`)})`, 20_000);
  const archived = (await s.c.request<{ bots: { id: string }[] }>("bot.archived", {})).bots;
  if (!archived.some((b) => b.id === id)) s.x.fail(`${id} isn't in bot.archived`);
  if ((await records(s.c)).some((b) => b.id === id)) s.x.fail(`${id} is still a record after the archive`);
  // The strip on the right, whose last sign led to it, stands in the bots' place until it is closed.
  await closeDialogs(s);
  // Settings' Archived bots, then Bring back.
  await s.w.click("[data-person]");
  await s.w.click(".list__bottom .nav-item.account");
  await s.w.click(`[data-section="archived"]`);
  const item = `[data-archived-bot=${JSON.stringify(id)}]`;
  await s.w.waitFor(`${name} under Archived bots`, `!!document.querySelector(${JSON.stringify(item)})`, 20_000);
  await s.w.click(`${item} .cl-settings__button`, "Bring back");
  await s.w.waitFor(`${name} back in MOSS's list`, `!!document.querySelector(${JSON.stringify(`[data-bot-row="${id}"]`)})`, 20_000).catch(async (err: unknown) => {
    // What the engine and the page say, beside the miss: a press that never reached Bring back leaves no note.
    const engine = `bot.records: ${(await records(s.c)).map((b) => b.id).join(", ")}; bot.archived: ${(await s.c.request<{ bots: { id: string }[] }>("bot.archived", {})).bots.map((b) => b.id).join(", ") || "none"}`;
    const note = await s.w.eval<string>("[...document.querySelectorAll('[data-settings=archived] [role=status]')].map((e) => e.textContent).join(' | ')").catch(() => "");
    return s.x.fail(`${s.x.why(err)} (${engine}; the Archived card's note: ${note || "none"})`);
  });
  const page = await s.c.request<{ events: { type: string }[] }>("bot.conversation", { id, limit: 200 });
  if (page.events.length < before) s.x.fail(`${name} came back with ${page.events.length} event(s), not its ${before}`);
  await openBot(s, id!, name);
  const bubbles = await s.w.waitFor<number>(`${name}'s conversation drawn whole`, "document.querySelectorAll('.messages .bubble').length || null", 20_000);
  return `${name} archived from Settings (bot.remove): gone from the list, in bot.archived and under Archived bots; Bring back: listed again with its conversation (${page.events.length} events, ${bubbles} bubbles drawn)`;
}


/** The long conversation's bot, seeded in the home before the daemon starts (`seedLongConversation`). */
export const LONG_BOT = { id: "chronicle", name: "Chronicle" } as const;
export const LONG_EVENTS = 20_000;
const longText = (n: number) => `Chronicle message ${n}`;

/** A bot with a long conversation already in the home, as the upgrade's copy brings the owner's own: its record, its
 *  instructions and its one conversation's log (20,000 records: user messages, turns and replies, written with the
 *  engine's own log writer), ending two days ago so the bot sorts after Alpha. The session's meta is left for the engine
 *  to make on open, as it does for a log whose meta was lost. Written before the daemon starts. */
export async function seedLongConversation(home: string): Promise<void> {
  const { SessionLogFile } = await import("../../packages/core/src/sessions/event-log");
  const { sessionLogPath, mainSessionIdFor } = await import("../../packages/core/src/sessions/ids");
  const { recordFile, instructionsFile } = await import("../../packages/core/src/bots/records");
  const { mkdirSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const id = LONG_BOT.id;
  if (existsSync(recordFile(home, id))) return;
  const session = mainSessionIdFor(id);
  const end = Date.now() - 2 * 24 * 3_600_000;
  const start = end - LONG_EVENTS * 1_000;
  for (const [file, text] of [[recordFile(home, id), `${JSON.stringify({ record: 1, id, name: LONG_BOT.name, madeBy: { kind: "user" }, createdAt: start }, null, 2)}\n`], [instructionsFile(home, id), "You keep a long chronicle."]] as const) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const log = new SessionLogFile(sessionLogPath(home, id, session), session);
  log.load();
  let seq = 0;
  let said = 0;
  const put = (body: Record<string, unknown>) => { log.append({ ...body, seq, sessionId: session, ts: start + seq * 1_000 } as never, { durable: false }); seq++; };
  while (seq < LONG_EVENTS) {
    const u = ++said;
    put({ type: "input", input: { from: "user", text: longText(u), device: "seeddevice000000000", sentAt: start + seq * 1_000, clientMessageId: `seed-${u}` }, disposition: "turn" });
    put({ type: "turn_started", origin: "user" });
    const b = ++said;
    put({ type: "driver", event: { type: "assistant_message", text: longText(b) } });
    put({ type: "turn_ended", end: { reason: "end_turn", text: longText(b) } });
  }
}

/** The long conversation: opened from the list (its first paint timed in the page), then the wheel over its messages until
 *  the oldest is drawn, each page load timed and the message at the top before it checked to be where it was after. */
async function longRow(s: UnitState): Promise<string> {
  try {
    return await longRowIn(s);
  } finally {
    // Put away after the row (archived, nothing deleted), so a whole run's later rows on this home (the cold start, the
    // idle check) don't start or idle with its 20,000 events.
    await s.c.request("bot.remove", { id: LONG_BOT.id }).catch(() => undefined);
  }
}

async function longRowIn(s: UnitState): Promise<string> {
  const rec = await s.x.until(`${LONG_BOT.name} as a record`, 30_000, async () => (await records(s.c)).find((b) => b.id === LONG_BOT.id), 500)
    .catch(() => s.x.fail(`the seeded bot ${LONG_BOT.id} isn't a record (the home's copy wasn't loaded)`));
  const more = (await s.c.request<{ events: unknown[]; hasMore: boolean }>("bot.conversation", { id: rec.id, limit: 1 })).hasMore;
  if (!more) s.x.fail("the seeded conversation has one event or none");
  const newest = longText(LONG_EVENTS / 2);
  const oldest = longText(1);
  // The page's own clock: the click's time, then the newest message's first drawing, and each page load (the list's
  // data-older going loading → back) with where the top message was before and after it.
  await s.w.eval(`(() => {
    const t = { clickAt: 0, firstAt: 0, loads: [], drift: [] };
    window.__mossLong = t;
    const seen = () => [...document.querySelectorAll('.messages .bubble')].some((b) => b.textContent === ${JSON.stringify(newest)});
    const top = (m) => { const r = m.getBoundingClientRect(); for (const b of m.querySelectorAll('.bubble')) { const x = b.getBoundingClientRect(); if (x.bottom > r.top + 4) return { text: b.textContent, y: x.top - r.top }; } return undefined; };
    let started = 0, before;
    const watchList = (m) => new MutationObserver(() => {
      const state = m.dataset.older;
      if (state === 'loading' && started === 0) { started = performance.now(); before = top(m); }
      else if (state !== 'loading' && started !== 0) {
        t.loads.push(performance.now() - started);
        started = 0;
        if (before !== undefined) { const b = [...m.querySelectorAll('.bubble')].find((x) => x.textContent === before.text); if (b) t.drift.push(Math.round(b.getBoundingClientRect().top - m.getBoundingClientRect().top - before.y)); }
      }
    }).observe(m, { attributes: true, attributeFilter: ['data-older'] });
    let watched;
    new MutationObserver(() => {
      if (t.clickAt !== 0 && t.firstAt === 0 && seen()) t.firstAt = performance.now();
      const m = document.querySelector('main.conversation .messages');
      if (m && m !== watched) { watched = m; watchList(m); }
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('mousedown', () => { if (t.clickAt === 0) t.clickAt = performance.now(); }, { capture: true, once: true });
    return true;
  })()`);
  await s.w.click(`[data-bot-row=${JSON.stringify(rec.id)}]`);
  await s.w.waitFor(`${LONG_BOT.name}'s newest message drawn`, "window.__mossLong.firstAt > 0 ? true : null", 60_000);
  const first = await s.w.eval<{ ms: number; count: number }>("({ ms: window.__mossLong.firstAt - window.__mossLong.clickAt, count: document.querySelectorAll('.messages .bubble').length })");
  const page = await s.w.main();
  const at = await s.x.until("the messages' place", 10_000, () => s.w.cdp.centerOf(page, ".messages"), 250);
  // A few small turns of the wheel first (a person's), each left to settle, so the page under the eye can be compared.
  const wheel = async (dy: number) => { await s.w.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: dy }, page); };
  const loadsOf = () => s.w.eval<{ loads: number[]; drift: number[]; older: string; top: string }>("({ loads: window.__mossLong.loads, drift: window.__mossLong.drift, older: document.querySelector('.messages')?.dataset.older ?? '', top: document.querySelector('.messages .bubble')?.textContent ?? '' })");
  for (let i = 0; i < 60 && (await loadsOf()).loads.length < 3; i++) { await wheel(-400); await sleep(350); }
  const small = await loadsOf();
  if (small.loads.length < 3) s.x.fail(`scrolling up read ${small.loads.length} earlier page(s) after 60 turns of the wheel`);
  if (small.drift.some((d) => Math.abs(d) > 450)) s.x.fail(`the message under the eye moved by ${small.drift.join(", ")} px when earlier pages went in above`);
  // Then the wheel on, as fast as it reads, until the start.
  const t0 = Date.now();
  for (let i = 0; i < 2_000; i++) {
    const now = await loadsOf();
    if (now.older === "start") break;
    if (Date.now() - t0 > 600_000) s.x.fail(`the start not reached in 10 minutes: ${now.loads.length} page(s) read, the top message "${now.top}"`);
    await wheel(-6_000);
    await sleep(80);
  }
  const done = await s.w.waitFor<{ top: string; count: number; start: string }>(`the oldest message (${oldest}) drawn at the start`, `(() => {
    const b = document.querySelector('.messages .bubble');
    const start = document.querySelector('[data-conversation-start]')?.textContent ?? '';
    return b && b.textContent === ${JSON.stringify(oldest)} && start !== '' ? { top: b.textContent, count: document.querySelectorAll('.messages .bubble').length, start } : null;
  })()`, 30_000);
  const all = await loadsOf();
  if (done.count !== LONG_EVENTS / 2) s.x.fail(`${done.count} bubbles drawn at the start, not the ${LONG_EVENTS / 2} messages of the conversation`);
  const sorted = [...all.loads].sort((a, b) => a - b);
  const pct = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0);
  const last10 = all.loads.slice(-10);
  return `${LONG_BOT.name} (${LONG_EVENTS} events seeded in the home): first paint ${Math.round(first.ms)} ms from the click (${first.count} bubbles, the latest page); ${all.loads.length} earlier pages read by the wheel to "${done.top}" at the start (${done.count} bubbles, each once), in ${Math.round((Date.now() - t0) / 1000)} s; a page load: median ${pct(0.5)} ms, 95th ${pct(0.95)} ms, max ${pct(1)} ms, the last ten (${done.count - 500}+ bubbles drawn) ${last10.map((x) => Math.round(x)).join("/")} ms; the message under the eye moved ${small.drift.join(", ")} px at the first loads`;
}

/** Opens Alpha's side panel and waits for her routine's row there; the row's selector. */
async function routineRowInPanel(s: UnitState, id: string): Promise<string> {
  await openBot(s, "alpha", "MOSS");
  await openSide(s, "Routines");
  const sel = `.side [data-routine=${JSON.stringify(id)}]`;
  await s.w.waitFor(`the routine ${id} in MOSS's strip on the right`, `!!document.querySelector(${JSON.stringify(sel)})`, 20_000);
  return sel;
}

/** Its form, under its row: what runs, pauses and changes it stands in there. The sign opens it, and shuts it again. */
async function routineForm(s: UnitState, sel: string): Promise<void> {
  if (!(await s.w.eval<boolean>(`!!document.querySelector(${JSON.stringify(`${sel} [data-routine-form]`)})`))) await s.w.click(`${sel} [data-routine-edit]`, "Edit");
  await s.w.waitFor("its form, with what it does", `!!document.querySelector(${JSON.stringify(`${sel} [data-routine-form] [data-routine-instructions]`)}) || null`, 20_000);
}

async function routineOf(s: UnitState, id: string): Promise<{ id: string; name: string; state: string; file: string; level: string; triggers: { type: string; summary: string }[] } | undefined> {
  return (await s.c.request<{ routines: { id: string; name: string; state: string; file: string; level: string; triggers: { type: string; summary: string }[] }[] }>("routine.list", { bot: "alpha" })).routines.find((r) => r.id === id);
}

/** A routine's file on this computer, from its tree path (`home/<Computer>/.moss/routines/<bot>/<name>.md`). */
const routineFile = (s: UnitState, tree: string) => join(s.x.home, "routines", ...tree.split("/").slice(4));

async function routineRunRow(s: UnitState): Promise<string> {
  const r = s.routine ?? s.x.fail("the panel row made no routine");
  const sel = await routineRowInPanel(s, r.id);
  const runsBefore = (await s.c.request<{ runs: unknown[] }>("routine.runs", { id: r.id })).runs.length;
  await routineForm(s, sel);
  await s.w.click(`${sel} [data-routine-run]`, "Run now");
  const said = await s.w.waitFor<string>("MOSS's word on the run", `document.querySelector(${JSON.stringify(`${sel} [data-routine-said]`)})?.textContent ?? null`, 30_000);
  if (!said.startsWith("Started")) s.x.fail(`Run now: "${said}"`);
  const run = await s.x.until("the run in routine.runs, ended", 120_000, async () => {
    const runs = (await s.c.request<{ runs: { outcome: string; summary?: string; session: string }[] }>("routine.runs", { id: r.id })).runs;
    return runs.length > runsBefore && runs[0]!.outcome !== "running" ? runs[0] : undefined;
  }, 500);
  // Her report came as a notification (not drawn raw), and she wrote it up: her reply is in the conversation.
  const written = await s.x.until("her written reply to the routine's report", 120_000, async () => {
    const events = (await s.c.request<{ events: { type: string; text?: string; sideThread?: string; ts?: number }[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;
    if (events.some((e) => e.type === "routine_result" && e.sideThread === run.session)) s.x.fail(`the raw result of ${r.name}'s run was drawn in her conversation beside her notification`);
    const notice = events.find((e) => e.type === "routine_notification" && e.sideThread === run.session);
    if (notice === undefined) return undefined;
    const reply = events.find((e) => e.type === "assistant_message" && (e.text ?? "").includes("ACCEPTANCE-TAG-MOSSROUTINE"));
    return reply !== undefined ? { notice: notice.text ?? "", reply: reply.text ?? "" } : undefined;
  }, 500);
  const bubble = await s.w.waitFor<string>("her written reply drawn in the conversation", `[...document.querySelectorAll('.messages [data-bubble=bot]')].map((n) => n.textContent).find((t) => (t ?? "").includes("ACCEPTANCE-TAG-MOSSROUTINE")) ?? null`, 60_000);
  const rawDrawn = await s.w.eval<boolean>(`[...document.querySelectorAll('.messages [data-bubble=note]')].some((n) => (n.textContent ?? "").startsWith(${JSON.stringify(`Routine "${r.name}"`)}))`);
  if (rawDrawn) s.x.fail(`the raw result of ${r.name}'s run is drawn in her conversation as a note`);
  // A second routine whose report finds nothing new: she ends her turn saying nothing — no bubble, no raw
  // result, and her list row stays read (the run itself is in routine.runs and its side thread opens from the panel).
  const qid = randomBytes(3).toString("hex").toUpperCase();
  const quietId = `r_quiet${randomBytes(4).toString("hex")}`;
  const quietName = `Acceptance quiet ${qid}`;
  mkdirSync(join(s.x.home, "routines", "alpha"), { recursive: true });
  const quietFile = join(s.x.home, "routines", "alpha", `acceptance-quiet-${qid.toLowerCase()}.md`);
  writeFileSync(quietFile, `---\nid: ${quietId}\nname: "${quietName}"\ntriggers:\n  - schedule: "every 24h"\n---\nACCEPTANCE-TAG-QUIET9 Release watch: if nothing new was found, say nothing.\n`);
  try {
    await s.x.until("the quiet routine listed", 30_000, async () => ((await routineOf(s, quietId))?.state === "active" ? true : undefined), 300);
    // The panel is still open from the run above with its routines as they stood then; close and reopen it so
    // the row reads the list again with the quiet routine in it.
    await s.w.eval(`document.querySelector('button[aria-label="Close the side panel"]')?.click()`);
    const qsel = await routineRowInPanel(s, quietId);
    const bubblesBefore = await s.w.eval<number>("document.querySelectorAll('.messages [data-bubble]').length");
    const unreadBefore = await s.w.eval<boolean>(`document.querySelector('[data-bot-row="alpha"]')?.classList.contains('is-unread') ?? false`);
    await routineForm(s, qsel);
    await s.w.click(`${qsel} [data-routine-run]`, "Run now");
    const qrun = await s.x.until("the quiet run in routine.runs, ended", 120_000, async () => {
      const runs = (await s.c.request<{ runs: { outcome: string; session: string }[] }>("routine.runs", { id: quietId })).runs;
      return runs[0] !== undefined && runs[0].outcome === "done" ? runs[0] : undefined;
    }, 500);
    await s.x.until("her quiet turn ended with nothing drawn", 120_000, async () => {
      const events = (await s.c.request<{ events: { type: string; sideThread?: string }[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;
      const at = events.findIndex((e) => e.type === "routine_notification" && e.sideThread === qrun.session);
      if (at < 0) return undefined;
      if (events.some((e) => e.type === "routine_result" && e.sideThread === qrun.session)) s.x.fail("the quiet run's raw result was drawn beside her notification");
      if (events.slice(at + 1).some((e) => e.type === "assistant_message")) s.x.fail("the quiet run still put a message in her conversation");
      return events.slice(at + 1).some((e) => e.type === "turn_completed") ? true : undefined;
    }, 500);
    const bubblesAfter = await s.w.eval<number>("document.querySelectorAll('.messages [data-bubble]').length");
    if (bubblesAfter !== bubblesBefore) s.x.fail(`the quiet run changed the conversation's bubbles (${bubblesBefore} -> ${bubblesAfter})`);
    const unread = await s.w.eval<boolean>(`document.querySelector('[data-bot-row="alpha"]')?.classList.contains('is-unread') ?? false`);
    if (unread !== unreadBefore) s.x.fail(`the quiet run changed Alpha's unread row (${unreadBefore} -> ${unread})`);
  } finally {
    await s.c.request("routine.edit", { bot: "alpha", id: quietId, patch: { paused: true } }).catch(() => undefined);
    rmSync(quietFile, { force: true });
  }
  return `Run now pressed on "${r.name}": "${said}"; routine.runs has the run (${run.outcome}${run.summary !== undefined ? `: ${run.summary.slice(0, 50)}` : ""}); her conversation shows her own reply ("${bubble.slice(0, 90)}") to a notification carrying "${written.notice.slice(0, 60)}", and no raw result; the quiet routine's run left no bubble and no unread row`;
}

async function routinePauseRow(s: UnitState): Promise<string> {
  const r = s.routine ?? s.x.fail("the panel row made no routine");
  const sel = await routineRowInPanel(s, r.id);
  await routineForm(s, sel);
  await s.w.click(`${sel} [data-routine-pause]`, "Pause");
  await s.w.waitFor("the routine shown paused", `document.querySelector(${JSON.stringify(sel)})?.dataset.state === 'paused' ? true : null`, 20_000)
    .catch(async () => s.x.fail(`it didn't pause: ${await s.w.eval<string>(`document.querySelector(${JSON.stringify(`${sel} [data-routine-said]`)})?.textContent ?? 'nothing said'`)}`));
  const paused = await routineOf(s, r.id);
  if (paused?.state !== "paused") s.x.fail(`the engine lists it ${paused?.state ?? "not at all"} after Pause`);
  const file = routineFile(s, paused.file);
  if (!/^paused: true$/m.test(readFileSync(file, "utf8"))) s.x.fail(`its file (${paused.file}) doesn't say paused`);
  await routineForm(s, sel);
  const off = await s.w.eval<boolean>(`(document.querySelector(${JSON.stringify(`${sel} [data-routine-run]`)})?.disabled ?? true) === true`);
  if (!off) s.x.fail("Run now is still on for a paused routine");
  await routineForm(s, sel);
  await s.w.click(`${sel} [data-routine-resume]`, "Resume");
  await s.w.waitFor("the routine shown on again", `document.querySelector(${JSON.stringify(sel)})?.dataset.state === 'active' ? true : null`, 20_000);
  const back = await routineOf(s, r.id);
  if (back?.state !== "active") s.x.fail(`the engine lists it ${back?.state ?? "not at all"} after Resume`);
  if (/^paused:/m.test(readFileSync(routineFile(s, back.file), "utf8"))) s.x.fail("its file still says paused after Resume");
  const next = await s.w.eval<string>(`document.querySelector(${JSON.stringify(`${sel} .routine__when`)})?.textContent ?? ''`);
  return `Pause pressed: the engine lists "${r.name}" paused, its file (${paused.file}) says paused: true, Run now is off; Resume pressed: active again, paused taken out of the file, "${next.slice(0, 60)}"`;
}

async function routineEditRow(s: UnitState): Promise<string> {
  const r = s.routine ?? s.x.fail("the panel row made no routine");
  let sel = await routineRowInPanel(s, r.id);
  // Its name, schedule and what it does.
  await routineForm(s, sel);
  const was = await s.w.waitFor<string>("what it does, as its file has it now", `(() => { const e = document.querySelector(${JSON.stringify(`${sel} [data-routine-instructions]`)}); return e ? e.value : null; })()`, 20_000);
  if (!was.includes("ACCEPTANCE-TAG-MOSSROUTINE")) s.x.fail(`the edit form shows "${was.slice(0, 80)}", not the routine's instructions`);
  const name = `${r.name} edited`;
  const t = tag("ROUTINEEDIT");
  await s.w.type(`${sel} [data-routine-name]`, name);
  // (The schedule as its own line, whichever way it is shown first.)
  await s.w.eval(`(() => { const e = document.querySelector(${JSON.stringify(`${sel} [data-routine-often]`)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, 'written'); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await s.w.type(`${sel} [data-routine-schedule]`, "every 12h");
  await s.w.type(`${sel} [data-routine-instructions]`, t);
  // Where it runs: three choices, the one it was made with chosen; another is picked.
  const threads = await s.w.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${sel} [data-routine-thread] input`)})].map((e) => e.value + (e.checked ? '*' : ''))`);
  if (threads.join() !== "main,fork*,new") s.x.fail(`the form's choices of where it runs are ${threads.join(", ") || "none"}, not main, fork (chosen) and new`);
  await s.w.click(`${sel} [data-routine-thread] label:has(input[value=new])`, "On the side, starts fresh");
  if (!(await s.w.eval<boolean>(`document.querySelector(${JSON.stringify(`${sel} [data-routine-thread] input[value=new]`)}).checked`))) s.x.fail("a press on the third choice of where it runs didn't choose it");
  // It runs on its bot's own model: the form offers none (the owner, 2026-12-27).
  if (await s.w.eval<boolean>(`document.querySelector(${JSON.stringify(`${sel} [data-routine-model]`)}) !== null`)) s.x.fail("the edit form offers a model of its own");
  await s.w.click(`${sel} [data-routine-save]`, "Save");
  const saved = await s.x.until("the engine's routine with the edit", 20_000, async () => {
    const v = await routineOf(s, r.id);
    return v !== undefined && v.name === name && v.triggers.some((x) => x.type === "schedule" && x.summary === "every 12h") ? v : undefined;
  }, 300).catch(async () => s.x.fail(`the edit didn't reach the routine: ${await s.w.eval<string>(`document.querySelector(${JSON.stringify(`${sel} [data-routine-said]`)})?.textContent ?? 'nothing said'`)}`));
  const text = readFileSync(routineFile(s, saved.file), "utf8");
  if (!text.includes(t) || !text.includes(`id: ${r.id}`)) s.x.fail(`its file (${saved.file}) doesn't hold the new instructions under its own id`);
  if (!/^thread: "?new"?$/m.test(text)) s.x.fail(`its file (${saved.file}) doesn't say thread: new: ${text.slice(0, 300)}`);
  if (/^model\s*:/m.test(text)) s.x.fail(`its file (${saved.file}) names a model of its own`);
  const got = await s.c.request<{ instructions: string }>("routine.get", { bot: "alpha", id: r.id });
  if (!got.instructions.includes(t)) s.x.fail("routine.get doesn't give the new instructions");
  s.routine = { id: r.id, name };
  await s.w.waitFor("the panel showing the new name", `[...document.querySelectorAll('.side .routine__name')].some((n) => n.textContent === ${JSON.stringify(name)}) ? true : null`, 20_000);
  // A file from before, or by hand, that names a level above this computer's: it works at the computer's, and no card asks for more.
  const computers = (await s.c.request<{ computers: { name: string; level: string }[] }>("computer.list", {})).computers;
  const here = computers[0] ?? s.x.fail("no computer listed");
  const above = LEVELS[LEVELS.indexOf(here.level as (typeof LEVELS)[number]) + 1] ?? s.x.fail(`${here.name}'s level ${here.level} is the highest: nothing is above it`);
  const before = await cardIds(s.c);
  const rid = `r_accept${randomBytes(4).toString("hex")}`;
  const hand = join(s.x.home, "routines", "alpha", "acceptance-raised.md");
  writeFileSync(hand, `---\nid: ${rid}\nname: "Acceptance raised"\nlevel: ${above}\ntriggers:\n  - schedule: "every 24h"\n---\nACCEPTANCE-TAG-MOSSRAISED\n`);
  const atOurs = async (what: string): Promise<void> => {
    const v = await s.x.until(what, 30_000, async () => { const x = await routineOf(s, rid); return x?.state === "active" ? x : undefined; }, 300)
      .catch(async () => s.x.fail(`${what}: it is ${(await routineOf(s, rid))?.state ?? "not listed"}`));
    if (v.level !== here.level) s.x.fail(`${what}: it works at ${v.level}, not at ${here.name}'s ${here.level}`);
  };
  await atOurs("the hand-written routine active at the computer's level");
  sel = await routineRowInPanel(s, rid);
  await routineForm(s, sel);
  await s.w.type(`${sel} [data-routine-instructions]`, "ACCEPTANCE-TAG-MOSSRAISEDAGAIN");
  await s.w.click(`${sel} [data-routine-save]`, "Save");
  const after = await s.x.until("its file with the edit", 30_000, async () => { const x = readFileSync(hand, "utf8"); return x.includes("ACCEPTANCE-TAG-MOSSRAISEDAGAIN") ? x : undefined; }, 300)
    .catch(async () => s.x.fail(`the edit didn't reach its file: ${await s.w.eval<string>(`document.querySelector(${JSON.stringify(`${sel} [data-routine-said]`)})?.textContent ?? 'nothing said'`)}`));
  if (/^level\s*:/m.test(after)) s.x.fail(`its file still names a level after an edit of what it does: ${after.slice(0, 300)}`);
  await atOurs("the edited one active at the computer's level");
  const raised = [...await cardIds(s.c)].filter((id) => !before.has(id));
  if (raised.length > 0) s.x.fail(`${raised.length} card(s) came up for a routine's level`);
  return `Edit on "${r.name}": the form showed its instructions as its file had them (routine.get); saved as "${name}", every 12h, new instructions, thread new, no model of its own: the engine and its file (${saved.file}, id ${r.id}) have them; a hand-written routine at ${above} works at ${here.name}'s ${here.level} with no card, and after an edit in MOSS its file names no level`;
}

async function memoryRow(s: UnitState): Promise<string> {
  // Alpha's memory folder as the upgrade's copy brings it: her index and a file it links to.
  const t = tag("MEMORY");
  const dir = join(s.x.home, "bots", "alpha", "memory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "MEMORY.md"), `# Alpha's memory\n\n- [Plans](acceptance-plans.md): what we planned.\n${t} <b>stays text</b>\n`);
  writeFileSync(join(dir, "acceptance-plans.md"), "Lisbon in March.\n");
  const served = (await s.c.request<{ entries: { path: string }[] }>("memory.list", { bot: "alpha" })).entries.map((e) => e.path);
  if (!served.includes("MEMORY.md") || !served.includes("acceptance-plans.md")) s.x.fail(`memory.list serves ${served.join(", ") || "nothing"}`);
  await openBotPanel(s, "alpha");
  await botPanelTab(s, "alpha", "memory");
  const listed = await s.w.waitFor<string[]>("her memory's files on her page", `(() => { const l = [...document.querySelectorAll('[data-memory-file]')].map((e) => e.getAttribute('data-memory-file')); return l.includes('acceptance-plans.md') ? l : null; })()`, 20_000);
  if (listed.join("|") !== served.join("|")) s.x.fail(`the page lists ${listed.join(", ")}, the engine serves ${served.join(", ")}`);
  await s.w.click(`[data-memory-file="MEMORY.md"] button`);
  const shown = await s.w.waitFor<{ text: string; markup: boolean; fields: number }>("MEMORY.md's text drawn", `(() => {
    const e = document.querySelector('[data-memory-file="MEMORY.md"] [data-memory-text]');
    return e ? { text: e.textContent, markup: !!e.querySelector('b'), fields: document.querySelectorAll('#memory textarea, #memory input, [data-memory-files] textarea, [data-memory-files] input, [data-memory-files] [contenteditable]').length } : null;
  })()`, 20_000);
  if (!shown.text.includes(t)) s.x.fail("the page's MEMORY.md isn't the file's text");
  if (shown.markup || !shown.text.includes("<b>stays text</b>")) s.x.fail("the memory file's markup was drawn as markup");
  if (shown.fields !== 0) s.x.fail(`the memory view has ${shown.fields} field(s) to edit with`);
  await openBot(s, "alpha", "MOSS");
  await openSide(s, "Library");
  // The Library is a page as wide as the window; the bot's own folder has no way in there (the owner, 2026-12-26).
  const folder = await s.w.waitFor<{ files: number; door: boolean }>("the Library's page", `(() => { const p = document.querySelector('.library-page .cl-page'); return p ? { files: p.querySelectorAll('[data-item]').length, door: !!p.querySelector('[data-bot-folder], [data-home-entry]') } : null; })()`, 20_000);
  if (folder.door) s.x.fail("the Library still has a way into the bot's own folder");
  return `the Library stands there with ${folder.files} file(s) and no way into the bot's folder. memory.list serves ${served.join(", ")}; her page lists the same, read only; MEMORY.md opened shows its text, its markup as text`;
}

/** A routine whose run fails: written by hand for Alpha (its instructions the fake provider's refusal, until healed),
 *  Run now in the side panel, and the bot is told it failed and why as a notification (not drawn raw) which she
 *  takes a turn on and writes up in her conversation. */
async function routineFailRow(s: UnitState): Promise<string> {
  const fid = randomBytes(3).toString("hex").toUpperCase();
  const rid = `r_fail${randomBytes(4).toString("hex")}`;
  const name = `Acceptance failing ${fid}`;
  mkdirSync(join(s.x.home, "routines", "alpha"), { recursive: true });
  writeFileSync(join(s.x.home, "routines", "alpha", `acceptance-failing-${fid.toLowerCase()}.md`), `---\nid: ${rid}\nname: "${name}"\ntriggers:\n  - schedule: "every 24h"\n---\nACCEPTANCE-FAIL-${fid}\n`);
  try {
    await s.x.until("the failing routine listed", 30_000, async () => ((await routineOf(s, rid))?.state === "active" ? true : undefined), 300);
    const sel = await routineRowInPanel(s, rid);
    await routineForm(s, sel);
    await s.w.click(`${sel} [data-routine-run]`, "Run now");
    const run = await s.x.until("its run in routine.runs, ended", 120_000, async () => {
      const runs = (await s.c.request<{ runs: { outcome: string; summary?: string; session: string }[] }>("routine.runs", { id: rid })).runs;
      return runs[0] !== undefined && runs[0].outcome !== "running" ? runs[0] : undefined;
    }, 500);
    if (run.outcome !== "failed") s.x.fail(`the run came out ${run.outcome}, not failed`);
    // The notification told her it failed and why; she took a turn on it and wrote in the conversation; no raw
    // result is drawn (her fake reply can't say the why in words, so the telling is read in the notification
    // itself and in the model request her write-up turn made).
    const told = await s.x.until("her failed notification and her reply", 120_000, async () => {
      const events = (await s.c.request<{ events: { type: string; text?: string; sideThread?: string; failed?: boolean; ts?: number }[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;
      if (events.some((e) => e.type === "routine_result" && e.sideThread === run.session)) s.x.fail(`the raw failed result of ${name} was drawn in her conversation beside her notification`);
      const notice = events.find((e) => e.type === "routine_notification" && e.sideThread === run.session);
      if (notice === undefined) return undefined;
      if (notice.failed !== true) s.x.fail(`the notification for ${name} doesn't say it failed: ${JSON.stringify(notice).slice(0, 200)}`);
      if (!/The run failed \(.+\)/.test(notice.text ?? "")) s.x.fail(`the notification for ${name} says no why: "${(notice.text ?? "").slice(0, 200)}"`);
      const asked = s.x.fake.requests.some((q) => q.lastUserText.includes(notice.text ?? ""));
      const replied = events.slice(events.indexOf(notice) + 1).some((e) => e.type === "assistant_message");
      return asked && replied ? notice.text ?? "" : undefined;
    }, 500);
    const bubble = await s.w.waitFor<string>("her reply drawn in the conversation after the failed run", `[...document.querySelectorAll('.messages [data-bubble=bot]')].map((n) => n.textContent).at(-1) ?? null`, 60_000);
    return `Run now on "${name}": routine.runs says failed; she was told "${told.slice(0, 110)}" as a notification, took a turn on it (her reply drawn: "${(bubble ?? "").slice(0, 80)}"), and no raw result is drawn`;
  } finally {
    s.x.fake.heal(fid);
    await s.c.request("routine.edit", { bot: "alpha", id: rid, patch: { paused: true } }).catch(() => undefined);
  }
}

/** A file dropped on the composer, by the browser's own drag events (DevTools' Input.dispatchDragEvent with a real file): it is
 *  named in the composer, Send carries it, and the bot's turn names its folder-tree path (a file outside the home folder is
 *  copied into the bot's scratch: the copy has the file's bytes). */
async function dropRow(s: UnitState): Promise<string> {
  await openBot(s, "alpha", "MOSS");
  const tag = `ACCEPTANCE-DROP-${randomBytes(3).toString("hex").toUpperCase()}`;
  const body = `%PDF-1.4 ${tag}\n`;
  const file = join(s.x.root, `acceptance-drop-${tag}.pdf`);
  writeFileSync(file, body);
  const page = await s.w.main();
  const at = await s.x.until("the composer's place", 10_000, () => s.w.cdp.centerOf(page, "[data-composer]"), 250);
  const data = { items: [], files: [file], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) await s.w.cdp.send("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data }, page);
  await s.w.waitFor("the dropped file named in the composer", `[...document.querySelectorAll('.composer [data-attached-file]')].map((n) => n.getAttribute('title') ?? '').find((t) => t.includes(${JSON.stringify(basename(file))})) ?? null`, 15_000);
  await s.w.click(".composer [data-attached-file] .staged__open");
  await s.w.waitFor("the dropped file in its own tab", `document.querySelector('.top-tab[data-front] [role=tab][aria-selected=true]')?.getAttribute("aria-label") === ${JSON.stringify(basename(file))}
    && document.querySelector('.file-page')?.getAttribute("aria-label") === ${JSON.stringify(basename(file))}
    && document.querySelectorAll('.bell > button').length === 1`, 15_000);
  await s.w.click(".top-tab[data-front] .top-tab__close");
  await s.w.waitFor("the chat back with the attachment still in the composer", `!document.querySelector(".file-page") && !!document.querySelector("main.conversation:not([hidden]) .composer [data-attached-file]")`, 15_000);
  const asked = s.x.fake.requests.length;
  await sendInMoss(s, "MOSS", `${tag} please read the file`);
  const turn = await s.x.until("the bot's turn naming the file", 120_000, async () => {
    const mine = s.x.fake.requests.slice(asked) as { lastUserText: string }[];
    return mine.find((r) => r.lastUserText.includes(tag) && r.lastUserText.includes("[File #1:"));
  }, 500);
  const named = /\[File #1: ([^\]]+)\]/.exec(turn.lastUserText)?.[1];
  if (named === undefined || !named.startsWith("home/")) s.x.fail(`the turn names the file as "${named}", not a folder-tree path`);
  const copy = join(s.x.userHome, named!.split("/").slice(2).join("/"));
  if (!existsSync(copy) || readFileSync(copy, "utf8") !== body) s.x.fail(`the bot's copy at ${copy} is missing or differs from the dropped file`);
  return `a PDF dropped on the composer is named there, Send carries it, and the bot's turn names ${named}, a copy with the file's bytes`;
}

/** The window that goes small while a bot works with the whole screen (packages/app-release/src/small-window.ts), and its own Stop (MOSS Code's: small-window-step.ts). */
async function smallRow(s: UnitState): Promise<string> {
  if (process.platform === "darwin" || process.env.CI !== "true") return "not run: a picture of the whole screen is taken only on a runner of Linux or Windows";
  const offered = async () => (await s.c.request<{ plugins: { tools: { name: string }[] }[] }>("tool.permissions", {})).plugins.some((p) => p.tools.some((t) => t.name === "js"));
  if (!(await s.x.until("a plugin to list js (tool.permissions)", 30_000, async () => ((await offered()) ? true : undefined), 500).catch(() => false))) return "not run: no OpenSky plugin lists js in this run";
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const here = (await s.c.request<{ computers: { self: boolean; computer: string }[] }>("settings.list", {})).computers.find((c) => c.self)?.computer ?? s.x.fail("settings.list names no environment of its own");
  const look = () => s.w.eval<{ size: string; small: boolean; stop: boolean; box: boolean }>("(() => { const has = (q) => (document.querySelector(q)?.getClientRects().length ?? 0) > 0; return { size: innerWidth + 'x' + innerHeight, small: document.querySelector('.window')?.hasAttribute('data-small') === true, stop: has('.small-stop'), box: has('.composer__box') }; })()");
  const own = await look();
  if (own.small || own.stop) s.x.fail(`before anything the window is ${JSON.stringify(own)}`);
  const running = async () => (await s.c.request<{ session?: { status?: string } }>("session.get", { id: a.mainSession })).session?.status;
  try {
    desktopLogin();
    // Nobody was asked about the screen in this home yet: she looks, her card asks, and the person allows it for good in MOSS's window.
    const before = await cardIds(s.c);
    await sendInMoss(s, "MOSS", callText("js", { code: "await cua.screen.getScreenshot({ emit: false }); nodeRepl.write('SEEN');", timeout_ms: 60_000 }));
    const card = await newCard(s, before, "her card about the screen", (k) => k.session === a.mainSession);
    const always = card.options.find((o) => o.id === "always")?.id ?? s.x.fail(`the card about the screen has no Always allow: ${JSON.stringify(card.options)}`);
    await s.w.pressApprove(card.id, always);
    // (She hears of the answer, which can be a turn of its own.)
    let quiet = 0;
    await s.x.until("her turn over after the answer", 60_000, async () => { quiet = (await running()) === "idle" ? quiet + 1 : 0; return quiet >= 5 ? true : undefined; }, 400);
    await s.x.until("MOSS's window at its own size before the turn", 20_000, async () => { const now = await look(); return !now.small && now.size === own.size ? true : undefined; }, 250);
    await sendInMoss(s, "MOSS", callText("js", { code: "await cua.screen.getScreenshot({ emit: false }); await new Promise((r) => setTimeout(r, 60_000)); nodeRepl.write('LOOKED');", timeout_ms: 90_000 }));
    const small = await s.x.until("MOSS's window small", 40_000, async () => { const now = await look(); return now.small && now.size !== own.size ? now : undefined; }, 250);
    if (small.size !== "380x520" || !small.stop || !small.box) s.x.fail(`small, the window is ${JSON.stringify(small)}`);
    if (await running() !== "prompting") s.x.fail(`the turn isn't running before Stop (${await running()})`);
    await s.w.click(".small-stop");
    const pressed = Date.now();
    await s.x.until("her turn over after Stop in the small window", 15_000, async () => ((await running()) === "idle" ? true : undefined), 200)
      .catch(async (e: unknown) => s.x.fail(`${s.x.why(e)}; the window says: ${await s.w.eval<string>("document.querySelector('.composer__why')?.textContent ?? 'nothing'")}`));
    const took = Date.now() - pressed;
    await s.x.until("MOSS's window back at its own size", 20_000, async () => { const now = await look(); return !now.small && now.size === own.size ? true : undefined; }, 250);
    return `${own.size}, then ${small.size} with her conversation, its box and Stop while she had the screen; Stop pressed there ended the turn after ${took} ms, and the window was ${own.size} again`;
  } finally {
    await s.c.request("settings.set", { computer: here, id: "opensky:foreground", value: "ask" }).catch(() => undefined);
    await s.c.request("session.interrupt", { id: a.mainSession }).catch(() => undefined);
  }
}

/** A turn that keeps running (the fake model's ACCEPTANCE-SLOW): the conversation's one status line, then its end. */
async function statusRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const id = randomBytes(3).toString("hex").toUpperCase();
  const toolWords = /mcp__|__|Used |tool_|\bBash\b|\bWebFetch\b|\.json|\//;
  const rowsBefore = await s.w.eval<number>("document.querySelectorAll('.messages [data-bubble]').length");
  // The fake model holds this turn open for about ten seconds (its server's idle limit), so the line is watched for from
  // the page itself: every phrase it takes, and every mood word in the list, is recorded as it changes.
  await s.w.eval(`(() => { window.__seenStatus = []; window.__seenMood = []; window.__seenBot = []; window.__seenTail = []; const note = () => {
    const mm = document.querySelector('.messages'); const tl = mm ? [...mm.children].slice(-3).map((x) => x.tagName + '.' + x.className + ':' + (x.textContent || '').slice(0, 30)).join(' | ') + ' / head=' + (document.querySelector('.conversation__who')?.textContent || '') : ''; if (window.__seenTail.at(-1) !== tl) window.__seenTail.push(tl);
    const b = [...document.querySelectorAll('.messages .bubble--bot')].map((x) => x.textContent.slice(0, 40)).join('|'); if (window.__seenBot.at(-1) !== b) window.__seenBot.push(b);
    const t = document.querySelector('.messages [data-status-line] [data-status-text]')?.textContent; if (t && window.__seenStatus.at(-1) !== t) window.__seenStatus.push(t);
    const m = document.querySelector('[data-bot-row=alpha] [data-mood-words]')?.textContent; if (m && window.__seenMood.at(-1) !== m) window.__seenMood.push(m);
  }; note(); new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true }); })()`);
  await sendInMoss(s, "MOSS", `ACCEPTANCE-SLOW-${id} keep going`);
  const phrase = await s.w.waitFor<string>("the status line while her turn runs", "document.querySelector('.messages [data-status-line] [data-status-text]')?.textContent ?? null", 20_000)
    .catch(async (err: unknown) => {
      const feed = await s.c.request<{ activity: { subject: { id: string }; state: string; tool?: string }[] }>("activity.list", { kind: "bots" }).then((r) => JSON.stringify(r.activity.find((x) => x.subject.id === "alpha"))).catch(() => "unreadable");
      const seen = await s.w.eval<string>("JSON.stringify({ status: window.__seenStatus, mood: window.__seenMood, bot: window.__seenBot.slice(-3), tail: window.__seenTail.slice(-4) })").catch(() => "unreadable");
      return s.x.fail(`${String((err as Error)?.message ?? err)}; seen in the page ${seen}; the engine's feed for Alpha: ${feed}`);
    });
  if (toolWords.test(phrase) || phrase.length > 60) s.x.fail(`the status line says "${phrase}": a tool name or an argument is on the screen`);
  const shape = await s.w.eval<{ lines: number; controls: number; cursor: string; told: string }>(`(() => {
    const l = document.querySelectorAll('.messages [data-status-line]');
    const e = l[0];
    return { lines: l.length, controls: e ? e.querySelectorAll('button, a, input, [tabindex], [role=button]').length : -1, cursor: e ? getComputedStyle(e).cursor : '', told: e?.querySelector('[role=status]')?.getAttribute('aria-live') ?? '' };
  })()`);
  if (shape.lines !== 1) s.x.fail(`${shape.lines} status lines are drawn, want exactly one`);
  if (shape.controls !== 0 || shape.told !== "polite") s.x.fail(`the line is not a plain polite status (controls ${shape.controls}, aria-live "${shape.told}")`);
  const moodWords = await s.w.eval<string>("document.querySelector('[data-bot-row=alpha] [data-mood-words]')?.textContent ?? ''");
  if (toolWords.test(moodWords) || moodWords.includes("·")) s.x.fail(`her list row says "${moodWords}": more than one short plain phrase`);
  const during = await s.w.eval<{ rows: number; text: string }>("({ rows: document.querySelectorAll('.messages [data-bubble]').length, text: document.querySelector('.messages')?.innerText ?? '' })");
  if (during.rows !== rowsBefore + 1) s.x.fail(`the conversation drew ${during.rows - rowsBefore} new rows for the turn, want 1 (the person's message)`);
  if (/Used |mcp__/.test(during.text)) s.x.fail("a tool row or a \"Used\" line is in her conversation");
  await s.c.request("session.interrupt", { id: a.mainSession });
  await s.w.waitFor("the line gone once the turn ended", "!document.querySelector('.messages [data-status-line]') ? 'gone' : null", 60_000);
  const after = await s.w.eval<{ text: string; tools: number }>("({ text: document.querySelector('.messages')?.innerText ?? '', tools: document.querySelectorAll('.messages [data-tool], .messages [data-tool-row]').length })");
  if (/Used |mcp__/.test(after.text) || after.tools !== 0) s.x.fail("a tool row is in her conversation after the turn");
  return `her running turn showed one plain line "${phrase}" (not a control, polite status) and her list row said "${moodWords}"; after the turn the line was gone and no tool row was drawn`;
}

/** The strip of bots is the iPhone's plain grey ground (the owner, 2026-12-23: its colours too), whatever is behind the window; and
 *  the glass the owner asked for (2026-11-22):
 *  its top bars float over their column, frosted and backed (MOSS Code's bar, one bar in both apps): what passes beneath a bar can't be
 *  read through it and doesn't disturb its title. The material itself is the window server's, and a headless
 *  offscreen window has none: what this row proves is what MOSS's own page does with one. The test build's glass seam gives the
 *  offscreen window the clear backing and the page's word that a material is behind it (what a real macOS window gets), a colour
 *  painted under the page stands in for the desktop, and the capture's pixels say what shows through. Not shown here: the
 *  system's own blur and saturation of the real desktop (the owner's screen judges that). */
const MAIN_MAX = 8;
/** The most letter-sized stripes may still differ at the window's very top, where what scrolls has gone soft (of 255): the gallery's own limit there
 *  (plugins/moss/plugins/shell/gallery/bot-glass.mjs). Below the soft edge they are 255 apart. */
const EDGE_TRACE_MAX = 20;
/** Measure the same conversation twice. The old layout kept the editor below the log.
 * GPU here is the GPU process's cumulative CPU, as in MOSS's idle sample, not GPU utilisation. */
async function scrollMaterials(w: MossWindow): Promise<void> {
  const cpu = async () => {
    const info = await w.cdp.send<{ processInfo: { type: string; cpuTime: number }[] }>("SystemInfo.getProcessInfo").catch((error: Error) => {
      console.log("CHROME_MAC process metrics unavailable: " + error.message);
      return undefined;
    });
    if (!info) return undefined;
    const rows = info.processInfo.filter(p => p.type.toLowerCase() === "gpu");
    return rows.length ? rows.reduce((n, p) => n + p.cpuTime, 0) : undefined;
  };
  try {
    for (const baseline of [true, false]) {
      await w.eval(`(() => {
        const pane = document.querySelector(".conversation");
        pane.toggleAttribute("data-floating", ${!baseline});
        const m = pane.querySelector(".messages");
        m.scrollTop = 300;
      })()`);
      await sleep(350);
      const start = await cpu();
      const sample = await w.eval<{ elapsed: number; frames: number; p95: number }>(`(async () => {
        const m = document.querySelector(".messages"), times = [];
        let last = await new Promise(requestAnimationFrame);
        const first = last;
        while (last - first < 3000) {
          const now = await new Promise(requestAnimationFrame);
          times.push(now - last);
          m.scrollTop = 300 + (now - first) * 0.4;
          last = now;
        }
        times.sort((a,b) => a-b);
        return { elapsed: last-first, frames: times.length, p95: times[Math.floor(times.length * 0.95)] };
      })()`);
      const end = await cpu();
      const share = start === undefined || end === undefined ? "unavailable" : ((end - start) * 100000 / sample.elapsed).toFixed(1) + "%";
      console.log(`CHROME_MAC ${baseline ? "before" : "after"} GPU-process CPU=${share} fps=${(sample.frames * 1000 / sample.elapsed).toFixed(1)} p95=${sample.p95.toFixed(1)}ms`);
    }
  } finally {
    await w.eval('document.querySelector(".conversation").setAttribute("data-floating", "")');
  }
}

/** A bot's character: picked on its look page, drawn at the top of its chat, alive in the list too, and taken away again. */
async function characterRow(s: UnitState): Promise<string> {
  // The person's setting is part of what is looked at, so the row says it: GitHub's Macs have Reduce Motion on, and then the list shows the still portrait.
  // (Each document has its own word for it, and one that opens later starts with the computer's.)
  const motion: Motion = async (value, where = "everywhere") => {
    const figures = (await s.w.cdp.documents()).filter((d) => d.url.startsWith("moss-figure:")).map((d) => d.session);
    for (const at of where === "figure" ? figures : [await s.w.main(), ...figures]) await s.w.cdp.send("Emulation.setEmulatedMedia", { features: value === undefined ? [] : [{ name: "prefers-reduced-motion", value }] }, at);
  };
  await motion("no-preference");
  try { return await characterParts(s, motion); } finally { await motion().catch(() => undefined); }
}

type Motion = (value?: "no-preference" | "reduce", where?: "everywhere" | "figure") => Promise<void>;

/** She lives in the list: with the window hidden she stands where she is and goes on when it is back; with less motion asked for the still portrait is there;
 *  while another bot's chat is open she is drawn there by herself, and back in her own it is the drawing at the top again. With less motion asked for the drawing at the top stands still too, but for a blink: what it says of that. */
async function aliveInList({ w }: UnitState, motion: Motion): Promise<string> {
  const row = "[data-bot-row=alpha]", canvas = `document.querySelector('${row} .live-portrait[data-alive] canvas')`;
  const mirrored = (when: string) => w.waitFor(`the drawing at the top of the chat, shown in the list too (${when})`, `!!${canvas} && !document.querySelector('${row} iframe')`, 60_000);
  const picture = `(() => { const from = ${canvas}; if (!from) return ""; const c = document.createElement("canvas"); c.width = from.width; c.height = from.height; c.getContext("2d").drawImage(from, 0, 0); return c.toDataURL(); })()`;
  const moves = async (when: string) => {
    const was = await w.eval<string>(picture);
    await w.waitFor(`the character moving in the list (${when})`, `(() => { const now = ${picture}; return now !== "" && now !== ${JSON.stringify(was)}; })()`, 30_000);
  };
  /** Of forty looks in ten seconds, how many saw the picture the look before it saw. */
  const same = (): Promise<number> => w.eval<number>(`(async () => { let was = "", n = 0; for (let i = 0; i <= 40; i++) { const now = ${picture}; if (i > 0 && now !== "" && now === was) n++; was = now; await new Promise((r) => setTimeout(r, 250)); } return n; })()`);
  await mirrored("picked");
  await motion("no-preference");
  await moves("picked");
  // Asked of the character alone, so the list goes on showing what is drawn at the top. What swings settles first.
  const lively = await same();
  await motion("reduce", "figure");
  await sleep(4_000);
  const calm = await same();
  if (calm < 24 || calm <= lively) throw new Error(`with less motion asked for, ${calm} of 40 looks at the character at the top saw it as the look before (${lively} while it moves)`);
  await motion("no-preference", "figure");
  await moves("less motion no longer asked for at the top");
  // What the window's own page is told when it is hidden and shown (main/preload.ts), in the character's document.
  const hidden = async (on: boolean) => {
    const docs = (await w.cdp.documents()).filter((d) => d.url.startsWith("moss-figure:"));
    if (docs.length === 0) throw new Error("the character's document isn't among the window's");
    for (const d of docs) await w.cdp.evaluate(d.session, `(document.documentElement.toggleAttribute("data-moss-paused", ${on}), document.dispatchEvent(new Event("moss:visibilitychange")), true)`);
  };
  await hidden(true);
  let last = "";
  for (const end = Date.now() + 30_000; ;) {
    const now = await w.eval<string>(picture);
    if (now !== "" && now === last) break;
    if (Date.now() > end) throw new Error("the character goes on moving in the list while the window is hidden");
    last = now;
    await sleep(2_000);
  }
  await hidden(false);
  await moves("the window was hidden");
  await motion("reduce");
  await w.waitFor("the still portrait in the list, with less motion asked for", `!!document.querySelector('${row} .live-portrait:not([data-alive]) img.bot-portrait') && !document.querySelector('${row} .live-portrait canvas')`, 20_000);
  await motion("no-preference");
  await mirrored("less motion no longer asked for");
  const other = await w.eval<string | null>(`document.querySelector('[data-bot-row]:not(${row})')?.getAttribute("data-bot-row") ?? null`);
  if (other === null) throw new Error("there is no second bot to go to");
  const open = async (id: string) => {
    await w.click(`[data-bot-row=${JSON.stringify(id)}]`);
    await w.waitFor("the bot's chat open", `document.querySelector('[data-bot-row][aria-current="true"]')?.getAttribute("data-bot-row") === ${JSON.stringify(id)}`, 20_000);
  };
  await open(other);
  await w.waitFor("the character alive in the list while another bot's chat is open", `!!document.querySelector('${row} .live-portrait[data-alive] iframe')`, 90_000);
  await open("alpha");
  await mirrored("back in her chat");
  await motion("no-preference");
  await moves("back in her chat");
  return `standing still at the top with less motion asked for (${calm} of 40 looks saw no change, ${lively} while it moves)`;
}

async function characterParts(s: UnitState, motion: Motion): Promise<string> {
  const { w, c, x } = s;
  await openBot(s, "alpha", "MOSS");
  const top = (): Promise<number> => w.eval<number>("Math.round(document.querySelector('.conversation__capsule').getBoundingClientRect().top)");
  const before = await top();
  const pick = async (label: string) => {
    await openLook(s, "alpha");
    const field = "[data-bot-setting=botFigure]";
    await w.waitFor("the character's choices on the look page", `[...(document.querySelector("${field} select")?.options ?? [])].some((o) => o.textContent === ${JSON.stringify(label)})`, 20_000);
    await w.eval(`(() => { const e = document.querySelector("${field} select"), o = [...e.options].find((x) => x.textContent === ${JSON.stringify(label)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(e, o.value); e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await w.click(`${field} button`);
    await closeDialogs(s);
  };
  const kept = async (): Promise<unknown> => (await c.request<{ plugins: { pluginId: string; settings: { key: string; value?: unknown }[] }[] }>("bot.pluginSettings", { id: "alpha" })).plugins.find((p) => p.pluginId === "moss/character")?.settings.find((f) => f.key === "botFigure")?.value;
  await pick("MOSS");
  await w.waitFor("the character at the top of the chat, the face gone", "!!document.querySelector('.bot-head[data-character] iframe') && !document.querySelector('.bot-head .face')", 90_000);
  const value = await kept(), after = await top();
  const inList = `document.querySelector("[data-bot-row=alpha] img.bot-portrait")?.getAttribute("src")?.startsWith("data:image/webp;base64,")`;
  await w.waitFor("its portrait in the list of bots, in the place of its face", `${inList} === true && !document.querySelector("[data-bot-row=alpha] .face")`, 60_000);
  const still = await aliveInList(s, motion);
  const refused = x.readLog(s.appLog).split("calls this second").length - 1;
  if (value !== "pack:moss/alpha-figure#alpha") x.fail(`the engine keeps ${JSON.stringify(value)} as the bot's character`);
  if (after !== before) x.fail(`the bot's name moved from ${before} to ${after}`);
  await pick("None");
  await w.waitFor("the face back at the top of the chat", "!!document.querySelector('.bot-head .face') && !document.querySelector('.bot-head iframe') && !document.querySelector('[data-bot-row=alpha] .bot-portrait')", 30_000);
  return `MOSS's character picked on its look page (kept as ${String(value)}), drawn in the face's place with the name at ${after} as before, its portrait in the list and then the same drawing, moving there, also after the window was hidden, with less motion no longer asked for, and after another bot's chat; ${still}; ${refused} of its calls turned away for the calls a second; None, and the face is back`;
}

async function glassRow(s: UnitState): Promise<string> {
  const { readPng } = await import("./ui-steps");
  const { x, w } = s;
  const logs = x.logs;
  await openBot(s, "alpha", "MOSS");
  // A waiting card docks the bar (nothing may lie over a sealed card's frame): the earlier rows answered theirs.
  if (await w.eval<boolean>("!!document.querySelector('.card')")) x.fail("a card still waits in MOSS's window: the bar is docked beside it, and the floating bar can't be looked at");
  const geometry = () => w.eval<{ list: { x: number; y: number; w: number; h: number }; middle: { x: number; y: number; w: number; h: number }; bar: { top: number; bottom: number }; dpr: number }>(`(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }; const bar = document.querySelector('.conversation__head').getBoundingClientRect(); return { list: r('.list'), middle: r('.middle'), bar: { top: bar.top, bottom: bar.bottom }, dpr: devicePixelRatio }; })()`);
  const shoot = async (name: string) => {
    const page = await w.main();
    const png = Buffer.from((await w.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, page)).data, "base64");
    writeFileSync(join(logs, `${name}.png`), png);
    return readPng(png);
  };
  const scheme = async (which: "light" | "dark") => {
    writeFileSync(s.appearanceFile, which);
    await w.waitFor(`the window in ${which}`, `matchMedia('(prefers-color-scheme: dark)').matches === ${which === "dark"} ? true : null`, 15_000);
    await sleep(500);
  };
  const notes: string[] = [];
  const media = async (reduced: boolean) => w.cdp.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-transparency", value: reduced ? "reduce" : "no-preference" },
    { name: "prefers-contrast", value: reduced ? "more" : "no-preference" },
    { name: "forced-colors", value: "none" },
  ] }, await w.main());
  const materials = () => w.eval<{ reduced: boolean; contrast: boolean; forced: boolean; plain: boolean; header: string; composer: string; composerGround: string; edge: string }>(`(() => ({
    reduced: matchMedia("(prefers-reduced-transparency: reduce)").matches,
    contrast: matchMedia("(prefers-contrast: more)").matches,
    forced: matchMedia("(forced-colors: active)").matches,
    plain: document.documentElement.hasAttribute("data-opaque"),
    header: [...document.querySelectorAll(".soft-edge--top > i")].map((i) => getComputedStyle(i).backdropFilter).find((f) => f !== "none") ?? "none",
    composer: getComputedStyle(document.querySelector(".composer__box")).backdropFilter,
    composerGround: getComputedStyle(document.querySelector(".composer__box")).backgroundColor,
    edge: [...document.querySelectorAll(".soft-edge--foot > i")].map((i) => getComputedStyle(i).backdropFilter).find((f) => f !== "none") ?? "none"
  }))()`);
  const scrollUnderGlass = async () => {
    await w.waitFor("her conversation's messages", "document.querySelectorAll('.messages .bubble').length || null", 30_000);
    // A conversation long enough to scroll: stand-in rows (copies of her own bubbles, in the page only) so a message can pass under the bar.
    // The one that is looked at under the bar is the row's own: one line of the person's in the middle of them, so neither the length of what was said nor how much of it
    // there is decides whether it fits under the bar, or whether enough stands below it to scroll it there.
    await w.eval(`(() => {
      const m = document.querySelector('.messages'); const end = m.lastElementChild;
      const rows = [...m.querySelectorAll('.bubble-row')];
      for (let i = 0; i < 40; i++) { const c = rows[i % rows.length].cloneNode(true); c.setAttribute('data-glass-filler', ''); c.querySelector('.bubble').style.minHeight = '56px'; m.insertBefore(c, end); if (i === 19) {
        const own = m.querySelector('.bubble-row--user').cloneNode(true); const b = own.querySelector('.bubble'); b.textContent = 'one line of mine'; b.style.minHeight = '56px'; own.replaceChildren(b);
        own.setAttribute('data-glass-filler', ''); own.setAttribute('data-glass-under', ''); m.insertBefore(own, end); } }
      return true; })()`);
    // Put actual messages under both glass surfaces. At the end of the
    // transcript the composer has only blank padding behind it.
    await w.eval(`(() => { const m = document.querySelector('.messages'); m.scrollTop = Math.round((m.scrollHeight - m.clientHeight) / 2); return true; })()`);
    await w.eval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  };
  try {
    await scrollUnderGlass();
    const native = await materials();
    console.log("MOSS_MATERIAL native " + JSON.stringify(native));
    // The app's own word decides the look (bar-look.ts): soft and frosted with graphics, opaque without them.
    const nativeLook = native.reduced || native.contrast || native.forced ? undefined : edgeProblem("the conversation's top", { plain: native.plain, filter: native.header });
    if (nativeLook !== undefined) x.fail(nativeLook);
    // Run the unchanged glass checks under the normal preference, and independently require
    // solid controls when accessibility requests them. The runner may start in either state.
    await media(true);
    const solid = await materials();
    console.log("MOSS_MATERIAL solid " + JSON.stringify(solid));
    if (solid.header !== "none" || solid.composer !== "none" || solid.edge !== "none") x.fail("reduced transparency left a conversation filter active");
    await media(false);
    // Where the window has no material (every other row's window, and a real one off macOS): the list is its solid colour.
    for (const which of ["light", "dark"] as const) {
      await scheme(which);
      const solid = await w.eval<{ translucent: boolean; list: string; body: string }>("({ translucent: document.documentElement.hasAttribute('data-translucent'), list: getComputedStyle(document.querySelector('.list')).backgroundColor, body: getComputedStyle(document.body).backgroundColor })");
      if (solid.translucent) x.fail(`with no material the page is told it has one (data-translucent is set)`);
      if (!/^rgb\(/.test(solid.list) || !/^rgb\(/.test(solid.body)) x.fail(`with no material, in ${which}, the list (${solid.list}) or the page (${solid.body}) isn't a solid colour`);
      notes.push(`no material, ${which}: list ${solid.list}, page ${solid.body}`);
    }
    // The material: the seam gives the offscreen window a clear backing and tells the page.
    writeFileSync(s.glassFile, "on");
    await w.waitFor("the page told it has a material", "document.documentElement.hasAttribute('data-translucent') ? true : null", 15_000);
    // A page that starts with a material (a real macOS window's start): the root says so at its first paint, from main's word read at the preload's start.
    await w.cdp.send("Page.reload", {}, await w.main());
    await w.waitFor("the page reloaded, told it has a material from its start", "document.documentElement.hasAttribute('data-translucent') && document.querySelectorAll('.list [data-bot-row]').length > 0 ? true : null", 30_000);
    await openBot(s, "alpha", "MOSS");
    await media(false);
    await scrollUnderGlass();
    const normal = await materials();
    console.log("MOSS_MATERIAL normal " + JSON.stringify(normal));
    const normalLook = edgeProblem("the conversation's top", { plain: normal.plain, filter: normal.header }) ?? edgeProblem("the conversation's foot", { plain: normal.plain, filter: normal.edge })
      ?? barProblem("the message box", { plain: normal.plain, filter: normal.composer, ground: normal.composerGround });
    if (normalLook !== undefined) x.fail(normalLook);
    for (const which of ["light", "dark"] as const) {
      await scheme(which);
      const g = await geometry();
      const img = await shoot(`moss-glass-unpainted-${which}`);
      if (img.bpp !== 4) { notes.push(`${which} unpainted: the capture keeps no alpha here`); } else {
        const alpha = (px: number, py: number) => img.rows[Math.round(py * g.dpr)]![Math.round(px * g.dpr) * 4 + 3]!;
        const list = alpha(g.list.x + 8, g.list.y + g.list.h * 0.6);
        const middle = alpha(g.middle.x + 8, g.middle.y + g.middle.h * 0.5);
        if (list !== 255) x.fail(`in ${which}, the strip isn't opaque (alpha ${list}; picture: logs/moss-glass-unpainted-${which}.png)`);
        if (middle !== 255) x.fail(`in ${which}, the conversation column isn't opaque (alpha ${middle})`);
        notes.push(`${which} unpainted: list alpha ${list}, conversation ${middle}`);
      }
    }
    // A vivid colour painted under the page (the desktop's stand-in): it shows through neither column.
    await w.eval("(() => { document.body.style.setProperty('background', '#FF00FF', 'important'); return true; })()");
    for (const which of ["light", "dark"] as const) {
      await scheme(which);
      const g = await geometry();
      const img = await shoot(`moss-glass-${which}`);
      const px = (x0: number, y0: number) => { const row = img.rows[Math.round(y0 * g.dpr)]!; const i = Math.round(x0 * g.dpr) * img.bpp; return [row[i]!, row[i + 1]!, row[i + 2]!]; };
      const magenta = (p: readonly number[]) => ((p[0]! - p[1]!) + (p[2]! - p[1]!)) / 2;
      const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
      const list = median(Array.from({ length: 15 }, (_, i) => Math.abs(magenta(px(g.list.x + 8, g.list.y + g.list.h * (0.33 + i * 0.04))))));
      const middle = median(Array.from({ length: 9 }, (_, i) => Math.abs(magenta(px(g.middle.x + 8, g.middle.y + g.middle.h * (0.3 + i * 0.05))))));
      if (list > MAIN_MAX) x.fail(`in ${which}, what is behind the window shows through the strip (magenta ${list.toFixed(0)}; picture: logs/moss-glass-${which}.png)`);
      if (middle > MAIN_MAX) x.fail(`in ${which}, what is behind the window shows through the conversation column (magenta ${middle.toFixed(0)}; picture: logs/moss-glass-${which}.png)`);
      notes.push(`${which}: list ${list.toFixed(0)}, conversation ${middle.toFixed(0)}`);
    }
    await w.eval("(() => { document.body.style.removeProperty('background'); return true; })()");
    // The bar: a message scrolled half under it passes beneath and can't be read through it; the first message and the newest stay
    // clear of it.
    const tops = await w.eval<{ first: number; bar: number }>(`(() => { const m = document.querySelector('.messages'); m.scrollTop = 0; return { first: m.firstElementChild.getBoundingClientRect().top, bar: document.querySelector('.conversation__head').getBoundingClientRect().bottom }; })()`);
    // At the top MOSS reads what is older. That is let finish first: what comes in above would stand between the row and the message it goes to.
    await w.eval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    await w.waitFor("nothing older being read any more", "document.querySelector('.messages').getAttribute('data-older') !== 'loading' ? true : null", 30_000);
    if (tops.first < tops.bar - 0.5) x.fail(`the conversation's first line (top ${tops.first}) is born under the bar (its bottom ${tops.bar})`);
    await w.eval(`(() => { const m = document.querySelector('.messages'); const bar = document.querySelector('.conversation__head').getBoundingClientRect(); const r = document.querySelector('[data-glass-under]').getBoundingClientRect(); m.scrollTop += (r.top + r.height / 2) - bar.bottom; return true; })()`);
    await sleep(400);
    // Since the design of 2026-12-24 no bar lies there: what passes under the head goes soft and pale towards the window's edge. Letter-sized stripes
    // under it are sharp below the soft edge and gone at the window's; a message there is one of the page's own and takes its presses.
    for (const which of ["light", "dark"] as const) {
      await scheme(which);
      const u = await w.eval<{ over: number; frost: string[]; plain: boolean; through: boolean; edge: number; left: number; top: number; dpr: number }>(`(() => {
        const br = document.querySelector('.conversation__head').getBoundingClientRect(), r = document.querySelector('[data-glass-under]').getBoundingClientRect();
        const edge = document.querySelector('.soft-edge--top'), er = edge.getBoundingClientRect(), pane = document.querySelector('.conversation').getBoundingClientRect();
        const p = document.createElement("div");
        p.dataset.blurProbe = "";
        p.style.cssText = "position:fixed;pointer-events:none;left:" + (pane.left + 24) + "px;top:" + pane.top + "px;width:72px;height:220px;background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 6px)";
        document.querySelector('.conversation__head').before(p);
        return { over: Math.round((Math.min(r.bottom, br.bottom) - Math.max(r.top, br.top)) / r.height * 100), frost: [...edge.children].map((i) => getComputedStyle(i).backdropFilter), plain: document.documentElement.hasAttribute("data-opaque"),
          through: getComputedStyle(edge).pointerEvents === "none", edge: er.bottom, left: pane.left + 60, top: pane.top, dpr: devicePixelRatio }; })()`);
      if (u.over < 30 || u.over > 70) x.fail(`the message couldn't be scrolled half under the head (${u.over}% of it is under)`);
      const soft = u.frost.length === 0 ? "the message under the head has no soft edge over it" : u.frost.map((f) => edgeProblem("the edge over the message", { plain: u.plain, filter: f })).find((p) => p !== undefined);
      if (soft !== undefined) x.fail(soft);
      if (!u.through) x.fail("the soft edge takes the presses of the message under it");
      await sleep(250);
      const img = await shoot(`moss-glass-bar-${which}`);
      await w.eval(`document.querySelectorAll("[data-blur-probe]").forEach(e => e.remove())`);
      const range = (y: number): number => { const row = img.rows[Math.round(y * u.dpr)]!, values = Array.from({ length: 36 }, (_, i) => row[Math.round((u.left - 18 + i) * u.dpr) * img.bpp]!); return Math.max(...values) - Math.min(...values); };
      const below = range(u.edge + 16), at = range(u.top + 4);
      if (below < 200) x.fail(`in ${which}, the page below the soft edge isn't sharp (stripes ${below} of 255)`);
      if (at > EDGE_TRACE_MAX) x.fail(`in ${which}, letters can be read at the window's top (stripes ${at} of 255 there, at most ${EDGE_TRACE_MAX}; picture: logs/moss-glass-bar-${which}.png)`);
      notes.push(`${which}: the message ${u.over}% under the head, stripes ${below} below the soft edge and ${at} at the window's top`);
    }
    // Distinguish real sampling from a translucent fill with an ignored filter.
    // The high-frequency stripes behind each surface should disappear with blur, and not show at all through the opaque ground of an app that draws without
    // graphics; there the reference takes the ground away as well, or it would show no stripes to compare with. (They lie UNDER the box, as the messages do: beside
    // it in the same layer they were drawn over a box that has no blur, which has no layer of its own.)
    const probes = await w.eval<{ x: number; y: number; name: string; dpr: number }[]>(`[".composer__box"].map(name => {
      const target = document.querySelector(name);
      const r = target.getBoundingClientRect();
      const p = document.createElement("div");
      p.dataset.blurProbe = "";
      const x = Math.round(r.left + r.width * 0.62), y = Math.round(r.top + r.height / 2);
      p.style.cssText = "position:fixed;pointer-events:none;left:" + (x-70) + "px;top:" + (y-20) + "px;width:140px;height:40px;z-index:-1;background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 6px)";
      target.before(p);
      return { x, y, name, dpr: devicePixelRatio };
    })`);
    try {
      await sleep(250);
      const blurred = await shoot("moss-material-stripes");
      const opaque = await w.eval<boolean>(`(() => { const plain = document.documentElement.hasAttribute("data-opaque"); document.querySelectorAll(".composer__box").forEach(e => { e.style.setProperty("backdrop-filter","none","important"); if (plain) e.style.setProperty("background","transparent","important"); }); return plain; })()`);
      await sleep(250);
      const plain = await shoot("moss-material-stripes-reference");
      for (const probe of probes) {
        const range = (img: typeof plain) => {
          const row = img.rows[Math.round(probe.y * probe.dpr)]!;
          const values = Array.from({ length: 60 }, (_, i) => row[Math.round((probe.x - 30 + i) * probe.dpr) * img.bpp]!);
          return Math.max(...values) - Math.min(...values);
        };
        const before = range(plain), after = range(blurred);
        console.log(`MOSS_MATERIAL ${probe.name} stripe range ${before} -> ${after}${opaque ? " (opaque)" : ""}`);
        if (before < 4 || after > before / 2) x.fail(`${probe.name}: ${opaque ? "the opaque ground did not cover" : "backdrop did not blur"} the stripe pattern (${before} to ${after})`);
        if (opaque && after >= 4) x.fail(`${probe.name}: the stripe pattern shows through the opaque ground (${after} of 255)`);
      }
    } finally {
      await w.eval(`document.querySelectorAll("[data-blur-probe]").forEach(e => e.remove()); document.querySelectorAll(".composer__box").forEach(e => { e.style.removeProperty("backdrop-filter"); e.style.removeProperty("background"); })`);
    }
    if (process.platform === "darwin") await scrollMaterials(w);
    // The newest: scrolled to the end it stands clear above the composer (the bar covers the top only).
    const end = await w.eval<{ gap: number }>(`(() => { const m = document.querySelector('.messages'); m.scrollTop = m.scrollHeight; const l = m.lastElementChild.previousElementSibling ?? m.lastElementChild; return { gap: m.getBoundingClientRect().bottom - l.getBoundingClientRect().bottom }; })()`);
    if (end.gap < -0.5) x.fail(`the newest message runs below the end of the scrolling area (${end.gap}px)`);
  } finally {
    await w.eval("(() => { document.body.style.removeProperty('background'); document.querySelectorAll('[data-glass-filler]').forEach((e) => e.remove()); return true; })()").catch(() => undefined);
    await w.cdp.send("Emulation.setEmulatedMedia", { features: [] }, await w.main());
    writeFileSync(s.glassFile, "off");
    writeFileSync(s.appearanceFile, "");
  }
  return `no material: the list was its solid colour (${notes.slice(0, 2).join("; ")}); with the material (the test seam), a magenta ground under the page showed through neither the strip nor the conversation (${notes.slice(2, 6).join("; ")}; at most ${MAIN_MAX}); what passes under the head goes soft and can't be read at the window's top (${notes.slice(6).join("; ")}; at most ${EDGE_TRACE_MAX}); the system's own blur of a real desktop isn't drawn here`;
}

/** The last row: MOSS Code's own answer key registered on the same computer (as MOSS Code's window registers it,
 *  `device.answerKey.set`, from a MOSS Code connection), then a card MOSS draws: MOSS Code's connection can't answer it,
 *  even signed with its own key, and MOSS's press still signs with MOSS's key and is taken. */
async function bothKeysRow(s: UnitState): Promise<string> {
  const code = await s.x.helloAs({});
  try {
    if (code.result.surface !== undefined && code.result.surface !== "code") s.x.fail(`MOSS Code's hello came back as ${String(code.result.surface)}`);
    const { privateKey } = generateKeyPairSync("ed25519");
    const pub = Buffer.from(createPublicKeyRaw(privateKey)).toString("base64");
    const set = await code.client.request<{ applied?: boolean }>("device.answerKey.set", { publicKey: pub, held: "none", signature: sign(null, Buffer.from(answerKeyStatement(s.device, pub, "none")), privateKey).toString("base64") });
    if (set.applied !== true) s.x.fail(`MOSS Code's key wasn't applied: ${JSON.stringify(set)}`);
    const a = await alpha(s.c);
    await openBot(s, "alpha", "MOSS");
    const before = await cardIds(s.c);
    const path = join(s.x.userHome, ".acceptance", `moss-both-${randomBytes(3).toString("hex")}.txt`);
    await sendInMoss(s, "MOSS", callText("Write", { file_path: path, content: "moss both\n" }));
    const card = await newCard(s, before, "the Write's approval card", (k) => k.session === a.mainSession);
    const place = await s.x.until("the card placed in her conversation in MOSS", 20_000, async () => {
      const p = await placementOf(s.c, card.id);
      return p?.kind === "conversation" && p.program === "moss" ? p : undefined;
    }, 300).catch(async () => s.x.fail(`the card is placed ${placeWords(await placementOf(s.c, card.id))}`));
    const option = approveOf(card);
    const at = Date.now();
    const own = sign(null, Buffer.from(programCardAnswerSigningInput({ program: "code", id: card.id, hash: card.hash, option, at })), privateKey).toString("base64");
    const fromCode = await code.client.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option, proof: { via: "device", device: s.device, at, signature: own, program: "code" } });
    if (fromCode.accepted) s.x.fail("MOSS Code's connection answered a card MOSS draws");
    if (!(await cardIds(s.c)).has(card.id)) s.x.fail("the card was answered from MOSS Code's connection");
    await s.w.pressApprove(card.id);
    await s.x.until("the card answered", 15_000, async () => ((await cardIds(s.c)).has(card.id) ? undefined : true), 300);
    const table = JSON.parse(readFileSync(join(s.x.home, "devices", "program-keys.json"), "utf8")) as { keys: Record<string, Partial<Record<string, { publicKey: string }>>> };
    const mossPub = Buffer.from(createPublicKeyRaw(mossKey(s.keyFile))).toString("base64");
    if (table.keys[s.device]?.moss?.publicKey !== mossPub) s.x.fail("the engine's moss key changed when MOSS Code's key came");
    return `MOSS Code's key registered beside MOSS's (device.answerKey.set applied); the card placed ${placeWords(place)}; MOSS Code's connection, signing with its own key: refused (${fromCode.reason ?? "no reason"}); MOSS's press taken with MOSS's own key, the engine's moss key unchanged`;
  } finally {
    // Left open until the run ends (it closes every connection it made): today's engine still pairs with the newest app
    // connection and stops when that one goes (the background host's lane changes it), which would take MOSS's engine away.
    void code;
  }
}

/** The bot editor: the made bot's own Settings page, its name, model and instructions edited, then the page left and
 *  opened again. */
async function editorRow(s: UnitState): Promise<string> {
  const id = s.made;
  if (id === undefined) s.x.fail("the make row made no bot to edit");
  const rec = (await records(s.c)).find((b) => b.id === id);
  if (rec === undefined) s.x.fail(`${id} isn't a record`);
  const name = `${nameOf(rec!.name)} Two`;
  const open = async () => {
    await openBotPanel(s, id!);
    await s.w.waitFor("the bot's own Settings page", `!!document.querySelector(${JSON.stringify(`[data-bot-page="${id}"][data-bot-tab="model"]`)})`, 20_000);
  };
  // Its name, on the page with its look: kept with Done.
  await openLook(s, id!);
  await s.w.type(`[data-bot-look=${JSON.stringify(id)}] .bot-look__name`, name);
  await s.w.click(".bot-look .finder__done");
  await s.x.until("the record's new name", 15_000, async () => ((await records(s.c)).find((b) => b.id === id) !== undefined && nameOf((await records(s.c)).find((b) => b.id === id)!.name) === name ? true : undefined), 300)
    .catch(async () => s.x.fail(`the name didn't change: ${await s.w.eval<string>("[...document.querySelectorAll('.bot-look [role=alert]')].map((n) => n.textContent).join(' | ') || 'nothing said'")}`));
  await s.w.waitFor("the look closed", `!document.querySelector("[data-bot-look]")`, 10_000);
  await open();
  // Its instructions, on their tab.
  await botPanelTab(s, id!, "instructions");
  const t = tag("EDIT");
  const text = `You are ${name}, edited in MOSS. Say ${t} when asked.`;
  await s.w.waitFor("its instructions field", `(() => { const e = document.querySelector('[data-instructions-text]'); return e && !e.disabled ? true : null; })()`, 20_000);
  await s.w.type("[data-instructions-text]", text);
  await s.w.click("[data-settings=instructions] .text-button--solid", "Save instructions");
  await s.x.until("the instructions kept", 15_000, async () => ((await s.c.request<{ text: string }>("bot.instructions.get", { id })).text === text ? true : undefined), 300);
  const model = (await records(s.c)).find((b) => b.id === id)?.model;
  // Left (its conversation) and opened again: all three shown as kept.
  await openBot(s, id!, name);
  await openLook(s, id!);
  const shownName = await s.w.waitFor<string>("its look opened again with its name", `(() => { const field = document.querySelector(${JSON.stringify(`[data-bot-look="${id}"] .bot-look__name`)}); return field ? JSON.stringify(field.value) : null; })()`, 20_000);
  await s.w.click(".bot-look .finder__done");
  // The panel opens on the model; the instructions are on their own tab.
  await open();
  await botPanelTab(s, id!, "model");
  // The model picker is drawn only once the page's own read of the models has come back (it is absent, not empty, until then):
  // waiting for it is the page's shape, not a retry (row 108 read "" off a page whose picker had not arrived on a slow runner).
  const shownModel = await s.w.waitFor<string>("the Model tab with what was kept", `(() => { const picker = document.querySelector('[data-model-picker]'); return picker ? JSON.stringify(picker.value) : null; })()`, 20_000);
  await botPanelTab(s, id!, "instructions");
  const shownInstructions = await s.w.waitFor<string>("the Instructions tab with what was kept", `(() => { const ins = document.querySelector('[data-instructions-text]'); return ins && !ins.disabled ? JSON.stringify(ins.value) : null; })()`, 20_000);
  const shown = { name: JSON.parse(shownName) as string, model: JSON.parse(shownModel) as string, instructions: JSON.parse(shownInstructions) as string };
  if (shown.name !== name) s.x.fail(`the page opened again shows the name "${shown.name}", not "${name}"`);
  if (shown.instructions !== text) s.x.fail("the page opened again doesn't show the edited instructions");
  if (model !== undefined && shown.model !== model) s.x.fail(`the page opened again shows the model "${shown.model}", not ${model}`);
  const listed = await s.w.eval<string>(`document.querySelector(${JSON.stringify(`[data-bot-row="${id}"] .row__name`)})?.textContent ?? ''`);
  if (listed !== name) s.x.fail(`the list names the bot "${listed}", not "${name}"`);
  return `${id}'s own settings panel: renamed "${name}" (the record and the list say so), its model ${model ?? "(the default)"} and its instructions kept; left for its conversation and opened again, the page shows all three`;
}

/** A bot's question while the person is in Settings: said there, answered in her conversation, and Settings as it was. */
async function underSettingsRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  await s.w.waitFor("her earlier turn ended (no Stop on the composer)", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 150_000);
  const layer = "[data-settings-layer]", search = `${layer} .cl-settings__nav .cl-settings__search-input`, words = "Appear";
  await s.w.click("[data-person]");
  await s.w.click(".list__bottom .nav-item", "Settings");
  await s.w.type(search, words);
  // The very field, to be known again: one drawn anew with the same words is not what was left.
  await s.w.waitFor("the words in Settings' search", `(() => { const f = document.querySelector(${JSON.stringify(search)}); if (f?.value !== ${JSON.stringify(words)}) return false; f.__left = true; return true; })()`);
  const t = tag("UNDER"), choice = "Use opus";
  await s.c.request("session.send", { id: a.mainSession, message: { text: `${t} ${callText("AskUserQuestion", { questions: [{ question: `Which model for ${t}?`, header: "Model", multiSelect: false, options: [{ label: "The default", description: "Whatever is picked." }, { label: choice, description: "A Claude model." }] }] })}`, clientMessageId: randomUUID() } }, 30_000);
  const line = `${layer}:not([hidden]) [data-over-waits]`;
  const said = await s.w.waitFor<string>("the line over Settings that she needs the person", `document.querySelector(${JSON.stringify(line)})?.textContent ?? null`, 120_000);
  if (!said.includes("MOSS")) s.x.fail(`the line names "${said}", not MOSS`);
  await s.w.click(line);
  const pending = ".messages [data-question-state=pending]";
  await s.w.waitFor("Settings aside and the question in her conversation", `document.querySelector(${JSON.stringify(layer)})?.hidden === true && [...document.querySelectorAll(${JSON.stringify(pending)})].some((q) => q.textContent.includes(${JSON.stringify(t)}))`);
  await s.w.waitFor("her turn ended with the question open", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  await s.w.click(`${pending} .ask__option`, choice);
  await s.w.waitFor("Settings back with the words in its search", `(() => { const l = document.querySelector(${JSON.stringify(layer)}), f = document.querySelector(${JSON.stringify(search)}); return l !== null && !l.hidden && f?.__left === true && f.value === ${JSON.stringify(words)}; })()`, 60_000);
  if (await s.w.eval<boolean>(`document.querySelector("[data-over-waits]") !== null`)) s.x.fail("the question is answered and the line is still over Settings");
  await closeDialogs(s);
  await s.w.waitFor("her turn after the answer ended", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  return `with "${words}" in Settings' search MOSS asked: the line said "${said}", a press led to the question in her conversation, and with it answered Settings was back with the words`;
}

/** A bot's question in MOSS (spec §5.5): the card in her conversation, answered right after the person's own press, and stopped from the composer. */
async function questionRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const ask = (t: string) => callText("AskUserQuestion", { questions: [{
    question: `Which model should the Codex agent use ${t}?`, header: "Model", multiSelect: false,
    options: [{ label: "Codex's default (Recommended)", description: "Whatever Codex picks for itself." }, { label: "Use opus", description: "A Claude model." }, { label: "Hold off", description: "Do nothing yet." }],
  }] });
  const pendingSel = ".messages [data-question-state=pending]";
  const mood = (where: string) => s.w.eval<string>(`document.querySelector(${JSON.stringify(where)})?.textContent ?? ''`);
  const events = async () => (await s.c.request<{ session: string; events: Record<string, unknown>[] }>("bot.conversation", { id: "alpha", limit: 400 })).events;

  // The row before may leave a slow turn running: a message sent now would fold into it, so the turn ends first.
  await s.w.waitFor("her earlier turn ended (no Stop on the composer)", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 150_000);

  // 1. The bot asks: the call returns at once (the model's next request carries the fixed words), her turn ends, the card stays, and she needs the person.
  const t = tag("ASK");
  const before = s.x.fake.requests.length;
  await sendInMoss(s, "MOSS", `${t} ${ask(t)}`);
  await s.w.waitFor("the question drawn in her conversation, pending", `[...document.querySelectorAll(${JSON.stringify(pendingSel)})].some((q) => q.textContent.includes(${JSON.stringify(t)}))`, 120_000);
  await s.w.waitFor("her turn ended with the question open (no Stop on the composer)", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  // The card is drawn the moment the call is made; the model's NEXT request (the one that carries the call's result) is made a beat later, and on a slow
  // Linux runner "no Stop on the composer" can read true before it: so it is waited for, and what is missing is named.
  const isFixed = (r: { toolResult?: { text: string } }) => r.toolResult?.text.startsWith("Asked. The person may answer whenever they like") === true;
  const fixed = await s.x.until("the model's next request carrying the ask's result", 30_000, async () => s.x.fake.requests.slice(before).find(isFixed), 300).catch(() => undefined);
  if (fixed === undefined) {
    const after = s.x.fake.requests.slice(before);
    const missing = after.length === 0 ? "no model request at all was made after the ask (the turn never went on)"
      : after.every((r) => r.toolResult === undefined) ? `${after.length} request(s) followed but none carries a tool result (the ask's result never reached the model)`
      : "a request carries a tool result, but not the fixed words";
    s.x.fail(`the model's next request doesn't carry the fixed words of the ask: ${missing} (its tool results: ${after.map((r) => JSON.stringify(r.toolResult?.text.slice(0, 80))).join(" | ")})`);
  }
  // The Agent tool the bot is offered is MOSS's own (packages/core/src/agents/tools.ts, shadowing the runtime's built-in one). The
  // runtime puts one family's aliases (fable, opus, sonnet, haiku) into the `model` property of any tool named Agent, so MOSS's names
  // the agent and its model in one plain `worker` string pointing at AgentModels ("<agent>" or "<agent>/<model>"), and has no `model`,
  // `model_id` or `backend` at all.
  const offeredAgent = s.x.fake.requests.map((r) => r.agentModel).find((m) => m !== undefined) as { model?: unknown; model_id?: unknown; backend?: unknown; worker?: { type?: string; enum?: unknown; description?: string } } | undefined;
  if (offeredAgent === undefined) s.x.fail("the bot's request offered no Agent tool");
  else if (offeredAgent.model !== undefined || offeredAgent.model_id !== undefined || offeredAgent.backend !== undefined || offeredAgent.worker?.type !== "string" || offeredAgent.worker.enum !== undefined || !/AgentModels/.test(offeredAgent.worker.description ?? "")) s.x.fail(`the bot's Agent tool tells the model its fields are ${JSON.stringify(offeredAgent).slice(0, 400)}, not one plain worker string that points at AgentModels and no model, model_id or backend`);

  // A bubble with its words and a row for each option (the design of 2026-12-24): a press answers, own words go in the message box.
  const card = await s.w.eval<{ words: string; options: string[]; open: boolean; box: boolean }>(`(() => { const q = document.querySelector(${JSON.stringify(pendingSel)}); const o = [...q.querySelectorAll('.ask__option')]; return { words: q.querySelector('.ask__question')?.textContent ?? '', options: o.map((x) => x.querySelector('bdi')?.textContent ?? ''), open: o.every((x) => !x.disabled), box: document.querySelector('main.conversation .composer__box textarea')?.disabled === false }; })()`);
  if (!card.words.includes(t)) s.x.fail(`the question reads "${card.words}"`);
  if (JSON.stringify(card.options) !== JSON.stringify(["Codex's default (Recommended)", "Use opus", "Hold off"])) s.x.fail(`the options drawn are ${JSON.stringify(card.options)}`);
  if (!card.open) s.x.fail("an option of the open question can't be pressed");
  if (!card.box) s.x.fail("the message box takes no words of the person's own while the question is open");
  const checkQuestionMood = async (asking: boolean) => {
    const state = `(() => {
      const row = document.querySelector('[data-bot-row="alpha"] [data-mood-words]')?.textContent;
      const face = document.querySelector('.conversation__who canvas')?.dataset.mood;
      const name = document.querySelector('.conversation__who')?.textContent;
      return row && face && name === "MOSS" && (row === "Needs you") === ${asking} && (face === "asking") === ${asking} ? "ready" : null;
    })()`;
    await s.w.waitFor(asking ? "the list and face ask for an answer above a name-only caption" : "the list and face leave the asking state", state, asking ? 30_000 : 60_000)
      .catch(async () => s.x.fail(`expected asking=${asking}, list "${await mood('[data-bot-row="alpha"] [data-mood-words]')}", face "${await s.w.eval<string>("document.querySelector('.conversation__who canvas')?.dataset.mood")}", caption "${await mood(".conversation__who")}"`));
  };
  await checkQuestionMood(true);
  const asked = (await events()).filter((e) => e.type === "question_asked" && JSON.stringify(e.questions).includes(t));
  if (asked.length !== 1) s.x.fail(`the log holds ${asked.length} question_asked for it, not 1`);
  const callId = String(asked[0]!.callId);

  // 2. The window's page is opened afresh (what closing and opening the window does: the engine, not the page, holds the question): it is still shown.
  await s.w.cdp.send("Page.reload", {}, await s.w.main());
  await s.w.waitFor("the page drawn again on her conversation with the question still pending", `[...document.querySelectorAll(${JSON.stringify(pendingSel)})].some((q) => q.textContent.includes(${JSON.stringify(t)})) ? 'shown' : null`, 60_000)
    .catch(async (err) => {
      await openBot(s, "alpha", "MOSS").catch(() => undefined);
      return s.x.fail(`${s.x.why(err)}: after the page was opened again the waiting question isn't drawn`);
    });

  // 3. A press on an option answers it LATER: it reaches her as the person's own message and starts a turn.
  const asked0 = s.x.fake.requests.length;
  await s.w.click(`${pendingSel} .ask__option`, "Use opus");
  await s.x.until("the model's next request carries the person's answer as their message", 120_000, () => s.x.fake.requests.slice(asked0).find((r) => r.lastUserText.includes('My answer to your question') && r.lastUserText.includes("Use opus")));
  // Its card stays and shows what was picked; no bubble says it again.
  const settled = (words: string) => `[...document.querySelectorAll('.messages [data-question-state=answered]')].find((q) => q.textContent.includes(${JSON.stringify(words)}))`;
  await s.w.waitFor("the question answered in its place, with what was picked", `(() => { const q = ${settled(t)}; return q && [...q.querySelectorAll('.ask__option[aria-pressed=true]')].map((o) => o.querySelector('bdi').textContent).join() === 'Use opus' ? 'drawn' : null; })()`, 60_000)
    .catch(async (err) => s.x.fail(`${s.x.why(err)} [the card shows: ${await mood(".messages [data-question]")}]`));
  await s.w.waitFor("her turn after the answer ended", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  const answered = await s.w.eval<{ n: number; controls: number; bubbles: number }>(`(() => { const all = [...document.querySelectorAll('.messages [data-question]')].filter((q) => q.textContent.includes(${JSON.stringify(t)})); return { n: all.length, controls: all.flatMap((q) => [...q.querySelectorAll('button:not(:disabled), input')]).length, bubbles: [...document.querySelectorAll('.bubble--user')].filter((b) => b.textContent.trim() === 'Use opus').length }; })()`);
  if (answered.n !== 1 || answered.controls !== 0 || answered.bubbles !== 0) s.x.fail(`the answered question is drawn ${JSON.stringify(answered)}: once, with nothing to press and no bubble beside it, is right`);
  const resolved = (await events()).filter((e) => e.type === "question_resolved" && e.callId === callId);
  if (resolved.length !== 1 || resolved[0]!.by !== "user" || JSON.stringify(resolved[0]!.answers).includes("Use opus") === false) s.x.fail(`the log's resolution is ${JSON.stringify(resolved)}, not one answer by the user`);
  await checkQuestionMood(false);

  // 4. A second question, answered in the person's own words in the message box: she is told in their message, they are their bubble, nothing is open.
  // (MOSS's window offers no Skip since the design of 2026-12-24; the phones do, and the engine's own rows hold what a skip does.)
  const u = tag("WORDS"), own = `Neither, ${u}`;
  await sendInMoss(s, "MOSS", `${u} ${ask(u)}`);
  await s.w.waitFor("the second question, pending", `[...document.querySelectorAll(${JSON.stringify(pendingSel)})].some((q) => q.textContent.includes(${JSON.stringify(u)}))`, 120_000);
  await s.w.waitFor("her turn ended with the second question open", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  // Her words after the question come in under the open card and push it up: a press measured before them lands where the option had just been.
  await s.w.waitFor("her words after the second question, under its card", `(() => { const q = [...document.querySelectorAll(${JSON.stringify(pendingSel)})].find((x) => x.textContent.includes(${JSON.stringify(u)})); return q !== undefined && [...document.querySelectorAll('.messages .bubble--bot')].some((b) => b.textContent.includes('ACCEPTANCE-DONE') && (q.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ? 'said' : null; })()`, 60_000);
  // With the pointer on an option, more that comes in under the card leaves it where it is; the pointer gone, the conversation follows its end again.
  const skipAt = () => s.w.eval<{ x: number; y: number; end: boolean } | null>(`(() => { const r = document.querySelector(${JSON.stringify(`${pendingSel} .ask__option`)})?.getBoundingClientRect(), m = document.querySelector('.messages'); return r === undefined ? null : { x: r.left + r.width / 2, y: r.top + r.height / 2, end: m.scrollHeight - m.clientHeight - m.scrollTop <= 12 }; })()`);
  const pointer = async (x: number, y: number) => s.w.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, await s.w.main());
  // What the page hears of the pointer and does with the view meanwhile, for a card that moved after all.
  await s.w.eval(`(() => {
    const at = performance.now(), m = document.querySelector('.messages'), seen = window.__cardSeen = [];
    const say = (what) => { const r = document.querySelector(${JSON.stringify(`${pendingSel} .ask__option`)})?.getBoundingClientRect(); seen.push(Math.round(performance.now() - at) + " " + what + " option " + (r ? Math.round(r.top) : "-") + " view " + Math.round(m.scrollTop) + "/" + (m.scrollHeight - m.clientHeight)); if (seen.length > 60) seen.shift(); };
    const name = (t) => t instanceof Element ? t.tagName.toLowerCase() + "." + [...t.classList].slice(0, 2).join(".") + (t.closest(${JSON.stringify(pendingSel)}) ? " (on the card)" : "") : String(t);
    for (const k of ["pointerover", "pointerleave", "pointercancel"]) m.addEventListener(k, (e) => say(k + " " + name(e.target)), true);
    for (const k of ["focus", "blur"]) window.addEventListener(k, (e) => { if (e.target === window) say("window " + k); });
    m.addEventListener("scroll", () => say("scroll"));
    new MutationObserver((all) => { const n = all.flatMap((x) => [...x.addedNodes]).filter((x) => x instanceof Element); if (n.length > 0) say("came " + n.map(name).join(",")); }).observe(m, { childList: true, subtree: true });
    say("start");
    return true;
  })()`);
  // At rest is the same place for a second: MOSS's own line comes in under the card a moment after her words and pushes it up once more, and a pointer sent where
  // it stood before that comes down beside it.
  let rest = await skipAt(), since = Date.now();
  await s.x.until("the option at rest, and the pointer on it", 20_000, async () => {
    const now = await skipAt();
    if (now === null || rest === null || Math.abs(rest.y - now.y) >= 1) { rest = now; since = Date.now(); return undefined; }
    if (Date.now() - since < 1_000) return undefined;
    await pointer(now.x, now.y);
    return true;
  }, 100);
  await sleep(300);
  const held = await skipAt() ?? s.x.fail("the second question has no option");
  // The page itself heard the pointer come onto the card: only then does what follows say anything of how it is held.
  const cardSeen = () => s.w.eval<string[]>("window.__cardSeen ?? []");
  const onCard = (await cardSeen()).findIndex((l) => l.includes("pointerover") && l.includes("(on the card)"));
  if (onCard < 0) s.x.fail(`the page never heard the pointer on the card; the page: ${(await cardSeen()).join(" | ")}`);
  if (rest === null || Math.abs(held.y - rest.y) > 1) s.x.fail(`the card moved from ${Math.round(rest?.y ?? -1)} to ${Math.round(held.y)} as the pointer came onto it; the page: ${(await cardSeen()).join(" | ")}`);
  // Two answers: MOSS's line, which comes in after the first, stands under the card as the second one comes.
  for (const v of [tag("UNDER"), tag("UNDER")]) {
    await s.c.request("session.send", { id: a.mainSession, message: { text: v, clientMessageId: randomUUID() } }, 30_000);
    await s.w.waitFor("her answer to a message from elsewhere, under the open card", `[...document.querySelectorAll('.messages .bubble--bot')].some((b) => b.textContent.includes(${JSON.stringify(v)})) ? 'said' : null`, 60_000);
    await sleep(1_000);
    const still = await skipAt() ?? s.x.fail("the second question went while the pointer was on it");
    if (Math.abs(still.y - held.y) > 1) s.x.fail(`with the pointer on an option the card moved from ${Math.round(held.y)} to ${Math.round(still.y)} when an answer came in under it; the page: ${(await cardSeen()).join(" | ")}`);
  }
  const under = (await cardSeen()).slice(onCard);
  for (const what of ["came div.bubble-row.bubble-row--bot", "came div.status-line"]) if (!under.some((l) => l.includes(what))) s.x.fail(`nothing of "${what}" came in while the pointer was on the card; the page: ${under.join(" | ")}`);
  await pointer(2, 2);
  await s.x.until("the conversation at its end again once the pointer left the card", 10_000, async () => ((await skipAt())?.end === true ? true : undefined));
  const words0 = s.x.fake.requests.length;
  await sendInMoss(s, "MOSS", own);
  await s.x.until("the model's next request carries the person's own words as their answer", 120_000, () => s.x.fake.requests.slice(words0).find((r) => r.lastUserText.includes("My answer to your question") && r.lastUserText.includes(own)));
  await s.w.waitFor("the words once as the person's own bubble, and the question closed in its place", `(() => { const q = ${settled(u)}; return q && q.querySelector('button:not(:disabled)') === null && [...document.querySelectorAll('.bubble--user')].filter((b) => b.textContent.trim() === ${JSON.stringify(own)}).length === 1 ? 'drawn' : null; })()`, 60_000)
    .catch(async (err) => s.x.fail(`${s.x.why(err)} [the card shows: ${await mood(".messages [data-question]")}]`));
  const second = (await events()).filter((e) => e.type === "question_asked" && JSON.stringify(e.questions).includes(u)).map((e) => String(e.callId));
  const gone = (await events()).filter((e) => e.type === "question_resolved" && second.includes(String(e.callId)));
  if (second.length !== 1 || gone.length !== 1 || gone[0]!.by !== "user" || !JSON.stringify(gone[0]!.answers).includes(own)) s.x.fail(`the second question's resolution is ${JSON.stringify(gone)}, not one answer by the user in their own words`);
  await s.w.waitFor("her turn after their words ended", `!document.querySelector('[data-composer] [data-stop]') ? 'quiet' : null`, 120_000);
  const view = await s.c.request<{ session: { needsYou?: { questions: number } } }>("session.get", { id: a.mainSession });
  if ((view.session.needsYou?.questions ?? 0) !== 0) s.x.fail(`the engine still counts ${view.session.needsYou?.questions} question(s) open after the answer`);
  await s.w.waitFor("no pending question in the window", `!document.querySelector(${JSON.stringify(pendingSel)}) ? 'quiet' : null`, 60_000);
  // 5. After that, a new message that makes the bot Write: the Write's approval card is raised and drawn in her conversation, the person's press approves it, the file is written.
  const wrote = join(s.x.userHome, ".acceptance", `moss-after-stop-${randomBytes(3).toString("hex")}.txt`);
  const afterStop = await turnInMoss(s, "MOSS", a.mainSession, callText("Write", { file_path: wrote, content: "after the stop\n" }), basename(wrote), 150_000)
    .catch(async (err) => s.x.fail(`${s.x.why(err)}: after the answered question, a new message that Writes got no approval card or no reply [the engine's log for her session ends: ${(await events()).slice(-6).map((e) => `${String(e.type)}${typeof e.text === "string" ? ` ${JSON.stringify(e.text.slice(0, 160))}` : ""}`).join(", ")}; the model's last requests offered Write: ${s.x.fake.requests.slice(-3).map((r) => `${r.tools.some((n) => n === "Write" || n.endsWith("__Write"))}/${r.answered}`).join(" ")}]`));
  if (afterStop.cards.length === 0) s.x.fail("the Write after the answer raised no approval card");
  if (!existsSync(wrote) || readFileSync(wrote, "utf8") !== "after the stop\n") s.x.fail(`the file the Write after the answer was to make isn't written (${wrote})`);
  return `the bot's question (its words and a row for each of three options) was open in her conversation: the call returned at once with the fixed words, her turn ended, "Needs you" showed in the list and her face asked above her name, and the question was still there after the page was opened again; a press on "Use opus" was the person's own (the log's resolution by user), reached her as their message and started her next turn, showed on the question itself with no bubble beside it, and "Needs you" went; a second question answered with "${own}" in the message box closed in its place, the words once as the person's bubble (resolved by user), with nothing left open; the next message that Writes raised its card, was approved by a press and wrote its file; the page while the pointer was on an option: ${under.join(" | ")}`;
}

async function failedTurnRow(s: UnitState): Promise<string> {
  const a = await alpha(s.c);
  await openBot(s, "alpha", "MOSS");
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  // The fake refuses the history even after a repair. The next message must clear this warning.
  await sendInMoss(s, "MOSS", `ACCEPTANCE-FAIL-HISTORY${suffix}`);
  await s.w.waitFor("one warning with Shorten chat and the technical line only in Details", `(() => {
    const cards = document.querySelectorAll('.messages [data-failed]');
    const card = cards[0];
    return cards.length === 1 && card.querySelectorAll('[role=alert]').length === 1 && card.querySelector('[data-shorten]')
      && card.innerText.includes('Nothing was lost') && !card.innerText.includes('tool_result')
      && card.querySelector('details:not([open])')?.textContent.includes('tool_result') && !document.querySelector('[data-composer] [data-stop]');
  })()`, 120_000);
  s.x.fake.heal("HISTORY" + suffix);
  // The provider refuses until it is healed: the card says so, and only another message goes on.
  const id = "CONFLICT" + suffix, words = `ACCEPTANCE-FAIL-${id}`;
  await sendInMoss(s, "MOSS", words);
  await s.w.waitFor("one card for the failed turn, with nothing to press", `(() => {
    const cards = document.querySelectorAll('.messages [data-failed]');
    return cards.length === 1 && !cards[0].querySelector('button') && !cards[0].innerText.includes('Nothing was lost') && !document.querySelector('[data-composer] [data-stop]');
  })()`, 120_000);
  s.x.fake.heal(id);
  await sendInMoss(s, "MOSS", words);
  const said = await botSaid(s, `ACCEPTANCE-REPLY-OK ${words}`, 120_000);
  await s.w.waitFor("the card gone", "!document.querySelector('.messages [data-failed]') ? 'gone' : null", 15_000);
  const page = await s.c.request<{ session: string; events: { type: string; text?: string }[] }>("bot.conversation", { id: "alpha", limit: 200 });
  const sent = page.events.filter((e) => e.type === "user_message" && e.text === words).length;
  if (sent !== 2) s.x.fail(`the words are in her conversation ${sent} time(s) (want 2: as often as the person sent them)`);
  if (page.session !== a.mainSession) s.x.fail("the next message went to another session");
  return `her turn failed and one card said why, with nothing to press; the person wrote again, the next turn completed ("${said.slice(0, 50)}"), and the card went`;
}
