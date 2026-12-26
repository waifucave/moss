// `session.composerOffers` (PH3): what the phone's composer offers in one conversation, answered in one read from the pieces the
// engine already has (the stage doors, the plugins' commands, the model list). The phone shows a row only when this says the door
// behind it is open, so no row is a promise the engine will refuse. Changes nothing. Owner: lane PH.
import {
  PUT_FILE_MAX_BYTES, SESSIONS_METHODS, STAGE_FILE_CHUNK_BYTES, STAGE_FILE_MAX_BYTES, STAGE_FILES_PER_MESSAGE_MAX, STAGE_IMAGE_MAX_BYTES, type Caller, type Level, type ModelListing, type SessionOption, type SessionView, type Text,
} from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { isPhoneCaller, type PhoneMay } from "../rpc/phone-door";

export interface ComposerOffersDeps {
  view(id: string): SessionView | undefined;
  /** Whether the conversation's own doors are open on this computer: a bot's main conversation that runs here, or a coding
   *  session here; false for any other session, one that has ended, or one another computer runs. Same rule as the stage doors. */
  heldHere(v: SessionView): boolean;
  /** The bot's model (a qualified id), or none. */
  botModel(bot: string): string | undefined;
  /** The models the session may run, as `models.list {session}` lists them, and the user's default. */
  models(session: string): Promise<{ models: readonly ModelListing[]; default?: string; options?: readonly SessionOption[] }>;
  /** What `session.offers` says of the session's agent and its levels: a plan mode, and the levels that mean something else for it. */
  levels?(session: string): Promise<{ plans?: true; levelNotes?: Partial<Record<Level, string>> }>;
  /** The plugins' commands, as `command.list` lists them. */
  commands(): readonly { name: string; description: Text }[];
  /** Whether this engine takes a phone's files at all (it knows the user's home). */
  filesOpen: boolean;
  phoneMay?: PhoneMay;
}

/** What another environment offers in a session of its own, as it is offered here: its pictures and files go there from here. */
export function offersFromThere(answer: unknown, caller: Extract<Caller, { kind: "user" }>, phoneMay: PhoneMay | undefined): unknown {
  const may = !isPhoneCaller(caller) || (caller.device !== undefined && phoneMay?.(caller.device) === true);
  const { files, modes, pictureChunks, ...rest } = SESSIONS_METHODS.sessionComposerOffers.result.parse(answer);
  return {
    ...rest, ...(may && files !== undefined ? { files: { ...files, maxBytes: Math.min(files.maxBytes, STAGE_FILE_MAX_BYTES, PUT_FILE_MAX_BYTES) } } : {}),
    ...(may && modes !== undefined ? { modes } : {}), ...(may && pictureChunks !== undefined ? { pictureChunks } : {}),
  };
}

// Only explicit mode selectors from the desktop list. Approval-owned modes have already been excluded.
export function composerModes(options: readonly SessionOption[] = []) {
  return options.filter(o => /^(?:[a-z]+[-_])?mode$/i.test(o.id))
    .flatMap(o => o.values.map(v => ({ option: o.id, id: v.value, name: v.name ?? v.value, selected: o.current === v.value }))).slice(0, 200);
}

const MAX_COMMANDS = 200;
const MAX_MODELS = 300;

export function composerOffersMethods(deps: ComposerOffersDeps): Record<string, MethodHandler> {
  const M = SESSIONS_METHODS.sessionComposerOffers;
  return {
    [M.name]: handler(M, async ({ id }, ctx) => {
      const caller = requireUser(ctx, "read what a composer offers");
      const v = deps.view(id);
      if (v === undefined || (v.kind === "bot" && v.bot === undefined)) throw new ContractError("not_found", `no session ${id}`);
      const bot = v.kind === "bot";
      if (!bot && v.kind !== "coding") throw new ContractError("refused", "a composer is a bot's conversation's or a coding session's");
      const here = deps.heldHere(v);
      const { models: listed, default: fallback, options } = await deps.models(id);
      // A side chat only reads: it has no mode to choose.
      const modes = bot || v.sideOf !== undefined || !here || !isPhoneCaller(caller) || !caller.device || !deps.phoneMay?.(caller.device) ? [] : composerModes(options);
      const model = bot ? deps.botModel(v.bot!) ?? fallback : v.model ?? fallback;
      const current = model === undefined ? undefined : listed.find((m) => m.id === model);
      // Pictures: the door is open, and the model, when it is known, takes them (a model the catalog doesn't know is given the chance).
      const pictures = here && current?.images !== false;
      // Files: the door is open for a phone the gate lets in now (the registry's record of it, as the door itself asks).
      const mayStage = here && deps.filesOpen && (!isPhoneCaller(caller) || (caller.device !== undefined && deps.phoneMay?.(caller.device) === true));
      return {
        kind: bot ? "bot" as const : "coding" as const,
        pictures,
        ...(modes.length ? { modes } : {}),
        ...(!bot && here && v.sideOf === undefined ? await deps.levels?.(id).catch(() => undefined) : undefined),
        ...(mayStage && pictures ? { pictureChunks: { maxBytes: STAGE_IMAGE_MAX_BYTES, chunkBytes: STAGE_FILE_CHUNK_BYTES } } : {}),
        ...(mayStage ? { files: { maxBytes: STAGE_FILE_MAX_BYTES, perMessage: STAGE_FILES_PER_MESSAGE_MAX, chunkBytes: STAGE_FILE_CHUNK_BYTES } } : {}),
        commands: deps.commands().slice(0, MAX_COMMANDS).map((c) => ({ name: c.name, description: c.description })),
        // A bot's model and effort are its user layer, which a phone doesn't set: no row (`session.setModel` refuses a bot's conversation).
        models: bot || !here ? [] : listed.filter((m) => m.signedIn).slice(0, MAX_MODELS).map((m) => ({ id: m.id, name: m.name, efforts: [...m.efforts], ...(m.shortName ? { shortName: m.shortName } : {}), ...(m.usual === undefined ? {} : { usual: m.usual }), ...(m.variantOf === undefined ? {} : { variantOf: { model: m.variantOf.model, label: m.variantOf.label } }) })),
        ...(bot || !here || model === undefined ? {} : { model }),
        efforts: bot || !here ? [] : [...(current?.efforts ?? [])],
        ...(bot || !here ? {} : (v.effort ?? current?.defaultEffort) === undefined ? {} : { effort: (v.effort ?? current?.defaultEffort)! }),
      };
    }),
  };
}
