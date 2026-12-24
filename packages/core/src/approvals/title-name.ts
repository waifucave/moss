// The one place that decides whether a NAME may stand in a card's title (spec 5.5; the owner's ruling of 2026-11-24).
//
// A card's title and sentences are the engine's own words, so a name someone else chose can't be a word of them: it could end the
// sentence early or say a different level ("Let "x" run at automatic?"). The default is a FIXED title with the name as a row of its own
// marked as a name (`name: true`). The owner settled the wording of the cards for MOSS's own agents and plugins by hand ("Start Codex?",
// "Download Claude Code's adapter?"), and for those the name is not the risk, so a title may carry a name only when the name is
//   - the engine's own constant, or
//   - the name of a plugin of MOSS's own bundled tree (the `moss/...` plugins shipped in the app), known by where the plugin was
//     loaded from (its install record), never by what its manifest says of itself.
// One more, by the controller's ruling of 2026-12-22, in the start card's sentence only: the model an agent will run on, by the name
// that agent's own list gives it, where the agent is one of MOSS's own plugins' (`listedModelName`); and, by the ruling of 2026-12-23,
// a model or provider with no such name by its id, as one unbroken word (`idInSentence`): which model starts is always read at first look.
// A third party's plugin or agent, an adapter registry's entry, an index's or npm's name, a routine's name (a bot chooses it), a
// session's title, a device's name and a tool's name from another computer never reach a title: always the fixed one.
//
// No builder interpolates a name into a title on its own: it asks `titleWithName`, so this file is the single decision.
//
// The one sentence under a title (`CardSay.line`) may carry more (the owner's design of 2026-12-24): a name somebody else chose, where it is
// short and plain (`nameInLine`), and what a bot says its own call is for (`describedAct`), which the card then says is the bot's own word.
// What decides the matter stands beside it from the sealed field, whatever the sentence says.
import { nameProblem } from "../devices/names";
import { isBundledMoss } from "../runtime-sdk/model-plugins/load";
import type { PluginRecord } from "../contracts/plugin-registry";
import { looksCredentialBearing, plainOf } from "./strings";

/** The longest name a title carries (a bundled plugin's names are short; a long one reads as a sentence). */
export const TITLE_NAME_MAX = 40;

/** Who the name belongs to, as the builder knows it. */
export type TitleNameOwner =
  /** The engine's own constant. */
  | { kind: "engine" }
  /** A plugin, as its install record says it was loaded; `undefined`: not in the registry (never trusted). */
  | { kind: "plugin"; record: Pick<PluginRecord, "id" | "source"> | undefined }
  /** A plugin whose bundled-ness the caller already read from the install record (`isBundledMoss`). */
  | { kind: "bundled"; bundled: boolean }
  /** Anyone else: a bot, a session, a device, an index, npm, another computer. Never trusted. */
  | { kind: "other" };

/** The name to put in a title, or undefined when the title is the fixed one. A trusted name is still held to the device-name rule
 *  (nothing invisible, no joiner beside an ASCII letter) and to a short length, and is drawn through the sealed pages' escape. */
export function trustedTitleName(owner: TitleNameOwner, name: string): string | undefined {
  const trusted = owner.kind === "engine" || (owner.kind === "plugin" && owner.record !== undefined && isBundledMoss(owner.record)) || (owner.kind === "bundled" && owner.bundled);
  if (!trusted) return undefined;
  if (name.length === 0 || name.length > TITLE_NAME_MAX || nameProblem(name) !== null) return undefined;
  // Letters, digits, spaces, dots, plus and hyphen: a name of ours is a word or two, never punctuation that could end or open a sentence.
  if (!/^[\p{L}\p{N} .+-]+$/u.test(name)) return undefined;
  return name;
}

/** Words the start card's sentence itself uses: a model's name that has one is never a word of it. */
const SENTENCE_WORDS = /(^|\s)(on|with|and|or|to|at|in|for|your|key|wants?)(\s|$)/i;
const SPELLED: Readonly<Record<string, string>> = { gpt: "GPT", glm: "GLM", oss: "OSS", vl: "VL" };

/** A model's plain name for the start card's sentence ("Cook wants to start OpenCode with Nova Ember 2"), from a row of the agent's own
 *  list, never from what a bot wrote; the caller has checked the agent is one of MOSS's own plugins'. A list that gives no name but the
 *  id has it read from the id's last part. Undefined, and then the model is said by its id, for a name that isn't a word or a few
 *  (`trustedTitleName`'s rule) or that uses the sentence's own words. */
export function listedModelName(id: string, name: string): string | undefined {
  const plain = name !== id ? name : id.slice(id.lastIndexOf("/") + 1).split(/[-_\s]+/).filter((w) => w !== "").map((w) => SPELLED[w.toLowerCase()] ?? w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return SENTENCE_WORDS.test(plain) ? undefined : trustedTitleName({ kind: "engine" }, plain);
}

/** The longest id the start card's sentence carries whole. */
const ID_MAX = 40;
/** A model's or a provider's id as a word of the start card's sentence: as it is, cut in the middle where it is very long. It stays one
 *  word: whatever isn't a letter, a digit or an id's own marks is drawn as "_". The card's field has it whole. */
export function idInSentence(id: string): string {
  const word = [...id.replace(/[^\p{L}\p{N}._:/+@~[\]-]+/gu, "_")];
  return word.length <= ID_MAX ? word.join("") : `${word.slice(0, 22).join("")}…${word.slice(-(ID_MAX - 23)).join("")}`;
}

/** A title: `named(name)` for a name that may stand in it, else `fixed`. */
export function titleWithName(owner: TitleNameOwner, name: string, named: (name: string) => string, fixed: string): string {
  const n = trustedTitleName(owner, name);
  return n === undefined ? fixed : named(n);
}

/** A name somebody else chose, for the one sentence of a card ("Alpha wants Morning to run fully automatic"): at most 40 letters, digits,
 *  spaces, dots, plus signs, hyphens and apostrophes, and nothing that ends or opens a sentence. Undefined for any other: the sentence says
 *  "a routine" then, and the name stands under it in its field. */
export function nameInLine(name: string | undefined): string | undefined {
  if (name === undefined || name.length > TITLE_NAME_MAX || nameProblem(name) !== null || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .+'’-]*$/u.test(name) || /\.(\s|$)/.test(name)) return undefined;
  return name.trim();
}

/** The longest description of a call the sentence takes. */
const DESCRIBED_MAX = 160;
/** What an asker wrote of its own call ("Delete the old build folder"), as the sentence takes it after "Alpha wants to": one line of at
 *  most 160 characters, one sentence that begins with what is done, with no path, address or code in it and nothing that looks like a key.
 *  Undefined for anything else: the engine's own sentence stands then. */
export function describedAct(said: unknown): string | undefined {
  if (typeof said !== "string") return undefined;
  const one = said.trim().replace(/\s+/g, " ").replace(/\.$/, "").replace(/^to (?=\p{L})/iu, "");
  if (one === "" || one.length > DESCRIBED_MAX || !one.isWellFormed() || plainOf(one) !== one || looksCredentialBearing(one)) return undefined;
  if (/[`<>{}|\\]|:\/\/|(^|[\s"'(])[~.]{0,2}\/|\w\/\w+\/|[.!?…](\s|$)/.test(one)) return undefined;
  const first = /^\p{L}+/u.exec(one)?.[0];
  if (first === undefined || NO_ACT.test(first)) return undefined;
  // Its own capital goes ("Delete" after "wants to"); a word written in capitals stays ("SSH into the server").
  return /^\p{Lu}\p{Ll}/u.test(one) || /^\p{Lu}\s/u.test(one) ? one.charAt(0).toLowerCase() + one.slice(1) : one;
}
/** Words a description that isn't an act begins with. */
const NO_ACT = /^(the|a|an|this|that|these|those|i|it|its|we|you|your|my|not|no|yes|please|now|just|(?!bring$|ping$|sing$|string$)\p{L}+ing)$/iu;
