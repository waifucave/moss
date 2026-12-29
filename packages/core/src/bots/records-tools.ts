// The core tools for bots as engine data (spec §6.1; the controller's rulings 3 and the reviewer's list for lane BT),
// served in a record bot's own conversation and side threads, never an agent's or a coding session's. Owner: lane BT.
//
// * `MakeBot` (`MAKE_BOT_TOOL`, the ONE core tool a bot makes a bot with; it replaces "a bot builds a bot" through the
//   plugin builder for bots): the maker sets the new bot's name, instructions, face and model; the model defaults to the
//   maker's and must be one the person has set up. Nothing exists until the person's yes on a card that names the maker
//   and shows the new bot's name, model and instructions in full; only a yes ON THE CARD makes it (`by: "card"`). A maker
//   has at most `PROPOSALS_PER_MAKER` waiting.
// * `EditBot` (`EDIT_BOT_TOOL`, edit-bot.ts): whatever a bot has, changed in the same fields.
// Every value a model chose goes on the card as a code value with the hiding characters made visible; the card's own
// words are MOSS's.
import type { CardWords } from "../approvals/card-words";
import { MAKE_BOT_TOOL, MakeBotInput, type CardFieldName, type SealedValue } from "@waifucave/moss-protocol";
import type { ApprovalDecision } from "../contracts/approval-broker";
import { isContractError } from "../contracts/common";
import { shownCode } from "../approvals/strings";
import { said } from "../settings-list/change-words";
import { ONLY_MOSS } from "../settings-list/bot-tools";
import { BotRows, botFields, botRows, CARD_ROW_MAX, CARD_TEXT_MAX, changesSettings, code, editBotTool, fail, nameOf, row, unanswered, type RecordToolsDeps } from "./edit-bot";
import type { CoreToolDef } from "./tools";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";

export { CARD_TEXT_MAX, type RecordToolsDeps } from "./edit-bot";

const MakeInput = MakeBotInput.extend({ settings: BotRows });

export function recordToolDefs(deps: RecordToolsDeps, sessionId: string): CoreToolDef[] {
  const caller = () => {
    const view = deps.host.get(sessionId);
    const bot = deps.host.callerOf(sessionId).bot;
    // A bot's own conversation and side threads only: an agent it started, and a coding session, make and edit no bot.
    if (view === undefined || bot === undefined || (view.kind !== "bot" && view.kind !== "side-thread")) return undefined;
    return bot;
  };
  const ask = async (bot: string, fields: Partial<Record<CardFieldName, SealedValue>>, words: CardWords): Promise<ApprovalDecision | undefined> => {
    if (deps.approvals === undefined) return undefined;
    return deps.approvals.request({
      kind: "confirm", session: sessionId, bot, origin: deps.host.turnOrigin(sessionId) ?? "bot", computers: [], effect: "other", fields, words, options: verbs("Make"),
    });
  };
  return [
    {
      name: MAKE_BOT_TOOL,
      description: "Makes a new bot: its name, its instructions (who it is and how it talks), and optionally a face (a shape and a colour), a model (yours by default; it must be one the person has set up) and its other settings. The person decides on a card that names you; the new bot exists only after their yes, with one continuous conversation of its own, and you may then edit its instructions with Write and Edit. Returns its id, or why not.",
      inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: botFields(false) },
      async run(raw) {
        const maker = caller();
        const store = deps.bots.records;
        if (deps.readOnly?.() === true) return fail("MakeBot was refused: this environment's level is read-only.");
        if (maker === undefined || store === undefined || !store.has(maker)) return fail("MakeBot works only in a bot's own conversation.");
        const parsed = MakeInput.safeParse(raw);
        if (!parsed.success) return fail(`MakeBot takes a name, and optionally instructions, a face and a model: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
        const { settings, ...input } = parsed.data;
        if (settings !== undefined && !changesSettings(deps, sessionId, maker)) return fail(`The bot wasn't made: leave settings out. ${ONLY_MOSS}`);
        // Every bot has the same rows: the maker's own say what each is called and takes.
        const found = await botRows(deps.settings, maker, nameOf(store.get(maker)!.name), settings);
        if (typeof found === "string") return fail(`The bot wasn't made: ${found}.`);
        const rest = [...(input.effort === undefined ? [] : [row("Effort", input.effort)]), ...(input.greeting === undefined ? [] : [row("Greeting", input.greeting)]),
          ...(input.visualAnswers === undefined ? [] : [row("Visual answers", said(input.visualAnswers))]),
          ...(input.ownWork === undefined ? [] : [row("Starts things by itself", said(input.ownWork))]),
          ...found.rows.map((r) => row(r.title, r.entry.choices?.find((c) => c.value === r.to)?.title ?? said(r.to)))];
        const long = [input.greeting, ...found.rows.map((r) => r.to)].some((v) => typeof v === "string" && v.length > CARD_ROW_MAX);
        if (long) return fail(`The bot wasn't made: a greeting or a setting is too long to show the person on a card (at most about ${CARD_ROW_MAX} characters).`);
        if (shownCode(input.instructions ?? "").length > CARD_TEXT_MAX) return fail(`Those instructions are too long to show the person on a card (at most about ${CARD_TEXT_MAX} characters); make the bot with shorter ones, then add to them with Write and Edit.`);
        const model = input.model ?? store.get(maker)?.model;
        if (model !== undefined) await deps.refreshModels?.().catch(() => undefined);
        const unavailable = model === undefined ? undefined : deps.unavailable?.(model);
        if (unavailable !== undefined) return fail(`The bot wasn't made: ${unavailable}.`);
        const setUp = model !== undefined && deps.setUp(model) ? [model] : [];
        let asked;
        try {
          asked = await store.proposeByBot(maker, input, setUp);
        } catch (err) {
          return fail(isContractError(err) ? err.message : "MakeBot failed.");
        }
        if (!("proposal" in asked)) return fail(`The bot wasn't made: ${asked.why}.`);
        const p = asked.proposal;
        // Whatever ends the ask (a refusal, a throw), the proposal never outlives it: a leaked one would hold one of the
        // maker's PROPOSALS_PER_MAKER places until a restart.
        let answered = false;
        try {
          const decision = await ask(maker, {
            title: { type: "text", text: "Make a new bot?" },
            what: { type: "text", text: "A bot of yours wants to make a new bot. A yes makes it, with these instructions and one conversation of its own; the bot that made it can then change its instructions." },
            source: code(maker),
            detail: { type: "rows", rows: [
              row("Name", p.input.name),
              row("Model", p.input.model ?? "your default model"),
              ...(p.input.face === undefined ? [] : [row("Face", [p.input.face.shape, p.input.face.color, p.input.face.eyes, p.input.face.temper, p.input.face.material].filter(Boolean).join(", ") || "from its name")]),
              ...rest,
            ] },
            command: { ...code(p.input.instructions ?? ""), language: "markdown" } as SealedValue,
          }, { labels: { source: "Asked by", detail: "The new bot", command: "Its instructions" }, title: "Make a new bot?", does: `make ${nameInLine(p.input.name) ?? "a bot"} with these instructions`, acts: nameInLine(p.input.name) === undefined ? ["detail"] : [] });
          if (decision === undefined) return fail("The bot wasn't made: MOSS can't ask the person here.");
          if (!decision.allowed || decision.by !== "card") return fail(unanswered(decision, "making that bot"));
          answered = true;
          const made = await store.answerProposal(p.id, true);
          await deps.bots.settled();
          if (made.outcome !== "made") return fail("The bot wasn't made.");
          let left = "";
          for (const r of found.rows) {
            try { await deps.settings!.set({ kind: "app" }, { computer: found.computer, id: `bot:${made.id}.${r.key}`, value: r.to, byBot: true, confirmed: true }); } catch { left += ` Its ${r.title} wasn't set; try EditBot.`; }
          }
          return { text: `Made ${made.id}.${left} It has its own conversation now: message it with SendMessage, and change its instructions with Write and Edit.`, isError: false };
        } finally {
          if (!answered && store.proposals().some((x) => x.id === p.id)) await store.answerProposal(p.id, false).catch(() => undefined);
        }
      },
    },
    editBotTool(deps, sessionId, caller),
  ];
}
