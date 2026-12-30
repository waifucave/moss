// `EditBot` (`EDIT_BOT_TOOL`): everything about a bot in one call, in `MakeBot`'s own fields: its name, instructions, face, model with
// its effort, greeting and visual answers, and the rest of its settings page (its voice, its tool type, a plugin's own per-bot
// fields) as `settings`, by the ids the one settings list gives them. What a call leaves out stays as it is.
//
// Who may change what is what it was before one tool did it all:
// * **Instructions** follow `instructionsEditRule`: a bot's own and those of a bot it made with no card, another bot's behind the card
//   that shows them whole.
// * **Everything else** is a setting, and MOSS's alone (`managesSettings`), in its own conversation, as through the settings tools: at
//   once when the person's own message asked for it, behind the card that says who wanted it otherwise (`wisher`). What lets the bot reach
//   more, its local network, waits for the card always (`needsTheirYes`).
// A call that needs either card gets ONE, with all of the call on it, and nothing is changed before the yes. The answer says what
// changed and what it was, with the call that puts it back.
import type { CardWords } from "../approvals/card-words";
import { BOT_FACE_COLORS, BOT_FACE_EYES, BOT_FACE_MATERIALS, BOT_FACE_SHAPES, BOT_FACE_TEMPERS, EDIT_BOT_TOOL, EditBotInput, instructionsEditRule, SettingValue, type BotPatch, type BotRecordView, type SealedValue, type SettingsEntry, type Text } from "@waifucave/moss-protocol";
import { z } from "zod";
import { wantedBy } from "../approvals/wanted-by";
import { plainOf, shownCode } from "../approvals/strings";
import type { ApprovalBroker, ApprovalDecision, ApprovalRequest } from "../contracts/approval-broker";
import { isContractError } from "../contracts/common";
import type { DurableSessionHost } from "../sessions/durable-host";
import { managesSettings, ONLY_MOSS, wisher, type SettingsTools } from "../settings-list/bot-tools";
import { said } from "../settings-list/change-words";
import { needsTheirYes } from "../settings-list/change-policy";
import { checkValue } from "../settings-list/entries";
import type { SettingsList } from "../settings-list/service";
import type { BotService } from "./service";
import type { CoreToolDef } from "./tools";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";

/** The longest text a card shows as one code value (the protocol caps a code value at 64,000). */
export const CARD_TEXT_MAX = 60_000;
/** The longest value a card's row shows whole (the protocol caps a row at 4,000). */
export const CARD_ROW_MAX = 3_800;

export interface RecordToolsDeps {
  bots: Pick<BotService, "records" | "settled" | "has" | "editBot">;
  host: Pick<DurableSessionHost, "get" | "callerOf" | "turnOrigin" | "turnInput">;
  approvals?: Pick<ApprovalBroker, "request">;
  /** The one settings list, for the rest of a bot's settings page. */
  settings?: Pick<SettingsList, "list" | "set">;
  /** The name the person knows a bot, a session or a plugin by, for a card that says who wanted a change. */
  nameOf?: SettingsTools["nameOf"];
  /** Whether the person has set a model up: a key or sign-in for it, and a plugin on that offers it. */
  setUp(model: string): boolean;
  /** Asks the local servers again where their answer is out of date, before the check (at most 1.5 s). */
  refreshModels?(): Promise<void>;
  /** Why a model can't be used now though it is set up (a local server that isn't running), or undefined. */
  unavailable?(model: string): string | undefined;
  /** Whether the session's computer is at the read-only level: then no bot is made and no instructions are written (read-only
   *  is absolute, as it is for the bot's own Write of its instructions). */
  readOnly?(): boolean;
}

export const nameOf = (t: Text): string => (typeof t === "string" ? t : t.en);
export const fail = (text: string) => ({ text, isError: true as const });
/** A text a model chose as a card shows it: its line breaks as they are, whatever hides or reorders text made visible. */
export const code = (s: string): SealedValue => ({ type: "code", code: shownCode(s.toWellFormed()) });
export const row = (label: string, value: string) => ({ label, value: plainOf(value).toWellFormed().slice(0, 4000) });

/** A card that ended without the person's own yes on it, in words for the bot. */
export function unanswered(d: ApprovalDecision, what: string): string {
  if (d.by === "card") return `The person said no to ${what}.`;
  if (d.by === "expired") return `Nobody answered the card for ${what} in time, so nothing happened.`;
  if (d.by === "withdrawn" || d.by === "cancelled") return `The card for ${what} was withdrawn before anyone answered, so nothing happened.`;
  return `Only the person's own answer on the card allows ${what}, and it ended without one, so nothing happened.`;
}

/** A bot's fields as both tools take them, so a bot learns one shape for the two. */
export function botFields(edit: boolean): Record<string, unknown> {
  const text = (maxLength: number, description: string, clears?: string) => ({ type: edit && clears !== undefined ? ["string", "null"] : "string", maxLength, description: edit && clears !== undefined ? `${description} null: ${clears}.` : description });
  return {
    name: { type: "string", minLength: 1, maxLength: 80, description: edit ? "Its new name; its id stays." : "The new bot's name; its id comes from it." },
    instructions: { type: "string", maxLength: 200_000, description: `Its <bot-instructions>${edit ? ", whole" : ""}: who it is, how it talks, what it cares about.` },
    face: {
      type: "object", additionalProperties: false, description: edit ? "Its look; a trait left out stays." : "Pins for its living-bot face; a trait left out comes from its name.",
      properties: {
        shape: { type: "string", enum: [...BOT_FACE_SHAPES] },
        color: { type: "string", description: `One of ${BOT_FACE_COLORS.join(", ")}, or #rrggbb. sky is blue; ink is black in light mode and white in dark.` },
        eyes: { type: "string", enum: [...BOT_FACE_EYES] },
        material: { type: "string", enum: [...BOT_FACE_MATERIALS] },
        temper: { type: "string", enum: [...BOT_FACE_TEMPERS] },
      },
    },
    model: text(200, `A qualified model id (<provider>/<model>) the person has set up${edit ? "." : "; yours by default."}`, "the person's default"),
    effort: text(32, "The model's effort, as the model names it.", "the model's own"),
    greeting: text(20_000, "What it says first in an empty conversation.", "none"),
    visualAnswers: { type: "boolean", description: "Links, photos, maps and sessions in its replies." },
    ownWork: { type: "boolean", description: "Sets routines by itself, without being asked. On unless turned off; set false when the person says they don't want that. Off: it makes one only when asked, and those it made on its own time, with no message of the person's, stand paused." },
    settings: { type: "object", additionalProperties: { type: ["string", "number", "boolean", "null"] }, description: "The rest of its settings page, such as its voice or tool type: each setting's id after `bot:<id>.` in SettingsSearch, with its value." },
  };
}

/** `settings`: ids of the bot's own rows of the list, after `bot:<id>.`. */
export const BotRows = z.record(z.string().min(1).max(280), SettingValue).optional();
const Input = EditBotInput.extend({ settings: BotRows });
/** The list's rows a field of its own stands for. */
const OWN_FIELDS: ReadonlySet<string> = new Set(["name", "model", "visualAnswers", "ownWork", "shape", "color", "eyes", "temper", "material"]);
const app = { kind: "app" } as const;

/** One of a bot's rows: what it is called there, what it is, and what it would be. */
export interface BotRow { key: string; title: string; entry: SettingsEntry; to: SettingValue }

/** The rows `settings` means on one bot, or why one can't be set. */
export async function botRows(list: RecordToolsDeps["settings"], bot: string, name: string, settings: z.infer<typeof BotRows>): Promise<{ rows: BotRow[]; computer: string } | string> {
  const asked = Object.entries(settings ?? {});
  if (asked.length === 0) return { rows: [], computer: "" };
  const here = (await list?.list(app))?.find((c) => c.self);
  if (here === undefined) return "its settings can't be read now";
  const rows: BotRow[] = [];
  for (const [key, to] of asked) {
    const shown = shownCode(key).slice(0, 200);
    if (OWN_FIELDS.has(key)) return `settings.${shown} has a field of its own: use that`;
    const entry = here.entries.find((e) => e.id === `bot:${bot}.${key}`);
    if (entry === undefined) return `there is no setting ${shown} on a bot; SettingsSearch lists them`;
    if (entry.kind === "secret") return `${entry.title} is a secret: it goes through Secrets, never the chat`;
    if (entry.change !== "yes") return `${entry.title} can't be changed from here`;
    try { checkValue(entry, to); } catch (err) { return err instanceof Error ? err.message : `${entry.title} doesn't take that`; }
    rows.push({ key, title: entry.title.startsWith(`${name}: `) ? entry.title.slice(name.length + 2) : entry.title, entry, to });
  }
  return { rows, computer: here.computer };
}

const inWords = (r: BotRow, v: unknown): string => r.entry.choices?.find((c) => c.value === v)?.title ?? said(v);

/** Who the turn's change is wanted by, when it isn't the person (`wisher`). */
export function wantedIn(deps: Pick<RecordToolsDeps, "host" | "nameOf">, sessionId: string): string | undefined {
  return wisher({ origin: () => deps.host.turnOrigin(sessionId) ?? "bot", started: () => deps.host.turnInput(sessionId), ...(deps.nameOf === undefined ? {} : { nameOf: deps.nameOf }) });
}

/** Whether this session is MOSS's own conversation, whose bot alone changes settings. */
export function changesSettings(deps: Pick<RecordToolsDeps, "host" | "bots">, sessionId: string, bot: string): boolean {
  return deps.host.get(sessionId)?.kind === "bot" && managesSettings(deps.bots.records?.get(bot));
}

export interface Change { label: string; was: string; now: string }

const FACE = [["shape", "Shape"], ["color", "Colour"], ["eyes", "Eyes"], ["temper", "Temper"], ["material", "Material"]] as const;
const lookOf = (b: BotRecordView, k: (typeof FACE)[number][0]): string | undefined => b.face?.[k] ?? (k === "material" ? "flat" : undefined);

/** What the call changes of the bot as it is now: the patch, its lines, and the patch that puts it back. A value it has already is no
 *  change. */
function changesOf(b: BotRecordView, instructionsNow: string, p: z.infer<typeof Input>): { patch: BotPatch; back: Record<string, unknown>; lines: Change[] } {
  const patch: BotPatch = {}, back: Record<string, unknown> = {}, lines: Change[] = [];
  if (p.name !== undefined && p.name !== nameOf(b.name)) {
    patch.name = p.name; back.name = nameOf(b.name);
    lines.push({ label: "Name", was: nameOf(b.name), now: p.name });
  }
  const face: Record<string, string> = {}, faceBack: Record<string, string> = {};
  for (const [k, label] of FACE) {
    const to = p.face?.[k], was = lookOf(b, k);
    if (to === undefined || to === was) continue;
    face[k] = to;
    if (was !== undefined) faceBack[k] = was;
    lines.push({ label, was: was ?? "From its name", now: to });
  }
  if (Object.keys(face).length > 0) { patch.face = face as BotPatch["face"]; back.face = faceBack; }
  for (const [k, label, none] of [["model", "Model", "Your default model"], ["effort", "Effort", "The model's own"], ["greeting", "Greeting", "None"]] as const) {
    const to = p[k], was = b[k] ?? null;
    if (to === undefined || to === was) continue;
    patch[k] = to; back[k] = was;
    lines.push({ label, was: was ?? none, now: to ?? none });
  }
  if (p.ownWork !== undefined && p.ownWork !== (b.ownWork !== false)) {
    patch.ownWork = p.ownWork; back.ownWork = !p.ownWork;
    lines.push({ label: "Sets routines by itself", was: said(!p.ownWork), now: said(p.ownWork) });
  }
  if (p.visualAnswers !== undefined && p.visualAnswers !== (b.visualAnswers !== false)) {
    patch.visualAnswers = p.visualAnswers; back.visualAnswers = !p.visualAnswers;
    lines.push({ label: "Visual answers", was: said(!p.visualAnswers), now: said(p.visualAnswers) });
  }
  if (p.instructions !== undefined && p.instructions !== instructionsNow) { patch.instructions = p.instructions; back.instructions = instructionsNow; }
  return { patch, back, lines };
}

/** A card's row: what it is and what it would be; a long value is what it would be alone. */
const cardRow = (c: Change) => row(c.label, c.was.length + c.now.length > 200 ? c.now : `${c.was} → ${c.now}`);

export function editBotTool(deps: RecordToolsDeps, sessionId: string, caller: () => string | undefined): CoreToolDef {
  return {
    name: EDIT_BOT_TOOL,
    description: "Changes a bot: whatever you give, all in one call, and leaves the rest. Your own instructions and those of a bot you made change at once; another bot's only after the person's yes on a card that shows them. Whether you set routines by yourself (ownWork) you change for yourself when the person says so; a bot's name, look, model and other settings only MOSS changes. The answer says what each was, with the call that puts it back.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["bot"],
      properties: { bot: { type: "string", description: "The bot's id, or its name." }, ...botFields(true) },
    },
    async run(raw) {
      const editor = caller();
      const store = deps.bots.records;
      if (editor === undefined || store === undefined) return fail("EditBot works only in a bot's own conversation.");
      const parsed = Input.safeParse(raw);
      if (!parsed.success) return fail(`EditBot takes a bot and what to change of it: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
      const p = parsed.data;
      if (p.instructions !== undefined && deps.readOnly?.() === true) return fail("EditBot was refused: this environment's level is read-only, so instructions aren't changed.");
      if (p.name?.trim() === "") return fail("A bot needs a name.");
      const same = store.list().filter((b) => nameOf(b.name).toLowerCase() === p.bot.toLowerCase());
      const target = store.get(p.bot) ?? (same.length === 1 ? same[0] : undefined);
      if (target === undefined) return fail(same.length > 1 ? `${same.length} bots are named ${p.bot}: use an id (${same.map((b) => b.id).join(", ")}).` : `There is no bot ${p.bot}.`);
      const { id } = target;
      const asks = Object.keys(p).filter((k) => k !== "bot" && k !== "instructions" && p[k as keyof typeof p] !== undefined);
      // One switch every bot has over itself (the owner, 2026-12-24): off whenever the person tells it to, on again only in a turn they started.
      const itsSwitch = id === editor && asks.length === 1 && p.ownWork !== undefined && (!p.ownWork || wantedIn(deps, sessionId) === undefined);
      const others = asks.length > 0 && !itsSwitch;
      if (others && !changesSettings(deps, sessionId, editor)) return fail(`Nothing was changed. Of a bot you change its instructions alone. ${ONLY_MOSS}`);
      const found = await botRows(deps.settings, id, nameOf(target.name), p.settings);
      if (typeof found === "string") return fail(`Nothing was changed: ${found}.`);
      const rows = found.rows.filter((r) => (r.entry.value ?? null) !== r.to);
      const { patch, lines } = changesOf(target, store.instructions(id), p);
      if (Object.keys(patch).length === 0 && rows.length === 0) return { text: `${id} is like that already; nothing was changed.`, isError: false };
      if (typeof patch.model === "string") {
        await deps.refreshModels?.().catch(() => undefined);
        const why = deps.unavailable?.(patch.model) ?? (deps.setUp(patch.model) ? undefined : `${patch.model} isn't a model the person has set up`);
        if (why !== undefined) return fail(`Nothing was changed: ${why}.`);
      }

      // The one card, where either half of the call needs one.
      const byRule = patch.instructions !== undefined && instructionsEditRule({ kind: "bot", id: editor }, target) === "card";
      const who = others ? wantedIn(deps, sessionId) : undefined;
      // A row that lets it reach more (its local network) is the person's own yes, also when they started the turn.
      const theirs = rows.some((r) => needsTheirYes(r.entry, r.to));
      if (byRule || theirs || who !== undefined) {
        const all = [...lines, ...rows.map((r): Change => ({ label: r.title, was: inWords(r, r.entry.value ?? null), now: inWords(r, r.to) }))];
        if (shownCode(patch.instructions ?? "").length > CARD_TEXT_MAX) return fail(`Those instructions are too long to show the person on a card (at most about ${CARD_TEXT_MAX} characters).`);
        const long = all.find((c) => c.now.length > CARD_ROW_MAX);
        if (long !== undefined) return fail(`${long.label} is too long to show the person on a card (at most about ${CARD_ROW_MAX} characters).`);
        const card = editCard({ editor, target, byRule, lines: all, instructions: patch.instructions });
        const request: ApprovalRequest = { ...card, session: sessionId, bot: editor, origin: deps.host.turnOrigin(sessionId) ?? "bot", computers: [], effect: "other" };
        if (deps.approvals === undefined) return fail("Nothing was changed: MOSS can't ask the person here.");
        const decision = await deps.approvals.request(who === undefined ? request : wantedBy(request, who));
        if (!decision.allowed || ((byRule || theirs) && decision.by !== "card")) return fail(unanswered(decision, others ? `changing ${id}` : `changing ${id}'s instructions`));
        if (!store.has(id)) return fail(`${id} was removed while the card waited.`);
        if (others && !changesSettings(deps, sessionId, editor)) return fail("Nothing was changed.");
      }

      // What it was is read again: a card may have waited while the person changed something themselves.
      const now = changesOf(store.get(id)!, store.instructions(id), p);
      const done = [...now.lines];
      if (Object.keys(now.patch).length > 0) {
        try {
          await deps.bots.editBot(id, now.patch);
        } catch (err) {
          return fail(`Nothing was changed: ${isContractError(err) ? err.message : "EditBot failed"}.`);
        }
      }
      const back: Record<string, unknown> = { bot: id, ...now.back };
      let stopped: string | undefined;
      for (const r of rows) {
        try {
          await deps.settings!.set(app, { computer: found.computer, id: r.entry.id, value: r.to, byBot: true, ...(theirs ? { confirmed: true } : {}) });
        } catch (err) {
          stopped = `${r.title} wasn't changed${isContractError(err) ? `: ${err.message}` : ""}.`;
          break;
        }
        back.settings = { ...(back.settings as object | undefined), [r.key]: r.entry.value ?? (r.entry.kind === "text" ? "" : null) };
        done.push({ label: r.title, was: inWords(r, r.entry.value ?? null), now: inWords(r, r.to) });
      }
      const told = [
        ...done.map((c) => `${c.label}: ${c.now} (was ${c.was}).`),
        ...(now.patch.instructions === undefined ? [] : ["Its instructions are changed; its next turn uses them."]),
      ];
      if (told.length === 0) return stopped === undefined ? { text: `${id} is like that already; nothing was changed.`, isError: false } : fail(stopped);
      return { text: `Changed ${id}. ${told.join(" ")}${stopped === undefined ? "" : ` ${stopped}`}\nTo undo: EditBot ${JSON.stringify(back)}`, isError: stopped !== undefined };
    },
  };
}

/** The card (exported for the cards' own tests): another bot's instructions alone, as ever; those with other changes; or, with none that need it, the settings' own. */
export function editCard(o: { editor: string; target: Pick<BotRecordView, "id" | "name">; byRule: boolean; lines: Change[]; instructions: string | undefined }): Pick<ApprovalRequest, "kind" | "change" | "fields" | "options"> & { words: CardWords } {
  const { byRule, lines } = o;
  const which = row("Bot", `${nameOf(o.target.name)} (${o.target.id})`);
  const command = o.instructions === undefined ? {} : { command: { ...code(o.instructions), language: "markdown" } as SealedValue };
  const labels = { ...(o.instructions === undefined ? {} : { command: "The new instructions" }), detail: lines.length > 0 ? "What changes" : "Which bot" };
  const detail: SealedValue = { type: "rows", rows: [which, ...lines.map(cardRow)] };
  const whose = o.editor === o.target.id ? undefined : nameInLine(nameOf(o.target.name));
  const them = o.editor === o.target.id ? "itself" : whose ?? "another bot";
  const does = o.instructions === undefined ? `change ${them} as listed` : lines.length === 0 ? `give ${them} these instructions` : `change ${them} as listed, and give ${o.editor === o.target.id ? "itself" : "it"} these instructions`;
  const said: Pick<CardWords, "title" | "does" | "acts"> = { title: "Change a bot?", does, acts: lines.length > 0 || (whose === undefined && them !== "itself") ? ["detail"] : [] };
  if (!byRule) return { kind: "change", change: "core-setting", fields: { title: { type: "text", text: "Change this bot?" }, detail, ...command }, words: { labels, ...said }, options: verbs("Change") };
  return {
    kind: "confirm",
    fields: {
      title: { type: "text", text: lines.length > 0 ? "Change another bot?" : "Change another bot's instructions?" },
      what: { type: "text", text: lines.length > 0
        ? "A bot of yours wants to change another bot as listed, and to replace its instructions with the text below. A yes does all of it."
        : "A bot of yours wants to replace another bot's instructions with the text below. A yes changes them from that bot's next turn." },
      source: code(o.editor), detail, ...command,
    },
    words: { labels: { source: "Asked by", ...labels }, ...said }, options: verbs("Change"),
  };
}
