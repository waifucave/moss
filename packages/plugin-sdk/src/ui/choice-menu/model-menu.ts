import { kitText } from "../kit-text";
// What the model menu lists, for MOSS Code's composer and its new session page: the newest of each model, the effort of the one in use, its
// faster modes, and the others one row further with a field to find them. Pure.
import { modelEnds } from "../../session-words";
import type { MenuSection } from "./ChoiceMenu";

export interface MenuModel {
  id: string;
  label: string;
  /** Where it runs: the provider, or "your subscription". */
  detail?: string;
  /** The provider holds a key or a sign-in now (`models.list`'s `signedIn`). */
  signedIn?: boolean;
  /** The effort levels this model takes (`models.list`'s `efforts`); none: it has no effort setting. */
  efforts?: string[];
  /** The level the provider uses when none is chosen. */
  defaultEffort?: string;
  /** A faster mode of another listed model (`models.list`'s `variantOf`): the base model's id and the provider's own word
   *  for the mode. The menu lists the base model once and offers its modes as choices. */
  variantOf?: { model: string; label: string };
  /** The day its provider ends it (`YYYY-MM-DD`), from a month before (`models.list`'s `endsOn`). */
  endsOn?: string;
}

/** The most models the menu itself lists; the others are one row further ("More models"). */
export const MAIN_MODELS = 6;
/** The newest version of each model by its name ("Claude Opus 5.5" over "Claude Opus 5", "GPT-6.2 Sol" over "GPT-6 Sol"), by id. A name with
 *  no number stands for itself; of two with one name the shorter id is the model, the other a dated copy of it. */
export function newestOfEach(models: readonly { id: string; label: string; detail?: string }[]): Set<string> {
  const best = new Map<string, { id: string; version: number[] }>();
  for (const m of models) {
    const at = /^(.*?)[\s-]?(\d+(?:\.\d+)*)(.*)$/.exec(m.label);
    const key = `${m.detail ?? ""}|${at === null ? m.label : `${at[1]}|${at[3]}`}`;
    const version = at === null ? [] : at[2]!.split(".").map(Number);
    const was = best.get(key);
    const newer = was === undefined ? 1 : version.map((v, i) => v - (was.version[i] ?? 0)).find((d) => d !== 0) ?? (version.length - was.version.length || was.id.length - m.id.length);
    if (newer > 0) best.set(key, { id: m.id, version });
  }
  return new Set([...best.values()].map((b) => b.id));
}
/** Each maker's sizes, the strongest first (the order of their own list prices): the menu lists them so, not by the alphabet. A name with none
 *  of these words keeps its place after them, in the order the engine lists it. */
const SIZES: readonly (readonly string[])[] = [["fable", "opus", "sonnet", "haiku"], ["astra", "sol", "terra", "luna"]];
export function sizeOf(label: string): number {
  const words = label.toLowerCase().split(/[^a-z0-9]+/);
  for (const sizes of SIZES) { const at = sizes.findIndex((s) => words.includes(s)); if (at >= 0) return at; }
  return SIZES[0]!.length;
}

/** What a dated copy's id ends with. */
const DATED = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;
/** A model's name without its maker's word before it, which its size and number don't need ("Opus 5.5"). */
export const shortName = (label: string): string => label.replace(/^Claude (?=[A-Z])/, "");

/** The most matches the field of "More models" lists at once. */
const FOUND_MODELS = 60;

/** The effort levels providers name; the menu's one sentence says what they are for. */
export const EFFORT_WORDS: Readonly<Record<string, { name: string; tag?: string }>> = {
  none: { get name() { return kitText("moss.kit.effort_words.none.name"); } },
  minimal: { get name() { return kitText("moss.kit.effort_words.minimal.name"); } },
  low: { get name() { return kitText("moss.kit.effort_words.low.name"); } },
  medium: { get name() { return kitText("moss.kit.effort_words.medium.name"); } },
  high: { get name() { return kitText("moss.kit.effort_words.high.name"); } },
  xhigh: { get name() { return kitText("moss.kit.effort_words.xhigh.name"); } },
  max: { get name() { return kitText("moss.kit.effort_words.max.name"); }, get tag() { return kitText("moss.kit.effort_words.max.tag"); } },
};
/** An effort level's name: ours for the ones known, the provider's own word with a capital for any other. */
export const effortName = (effort: string): string => EFFORT_WORDS[effort]?.name ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;

const W = {
  get effort() { return kitText("moss.kit.menu.effort"); },
  get effortIntro() { return kitText("moss.kit.menu.effortIntro"); },
  get effortDefault() { return kitText("moss.kit.menu.effortDefault"); },
  get speed() { return kitText("moss.kit.menu.speed"); },
  get standardSpeed() { return kitText("moss.kit.menu.standardSpeed"); },
  get moreModels() { return kitText("moss.kit.menu.moreModels"); },
  get findModel() { return kitText("moss.kit.menu.findModel"); },
  allModels: (n: number) => kitText("moss.kit.menu.allModels", { n }),
};

export interface ModelMenuInput {
  model: string;
  effort?: string;
  models: readonly MenuModel[];
  /** The effort levels of the model in use. */
  efforts?: readonly string[];
  defaultEffort?: string;
  onChange: (to: { model: string; effort?: string }) => void;
  /** What the field under "More models" holds, and whether the models of providers not signed in are listed there too. */
  find: string;
  onFind: (value: string) => void;
  all: boolean;
  onAll: () => void;
}

/** The menu's sections. A model's faster modes are their own models (`variantOf`): each base model is listed once, and "Speed" offers the
 *  modes of the one in use, its standard speed first. */
export function modelSections({ model, effort, models, efforts = [], defaultEffort, onChange, find, onFind, all, onAll }: ModelMenuInput): MenuSection[] {
  const currentBase = models.find((m) => m.id === model)?.variantOf?.model ?? model;
  const bare = (id: string) => id.slice(id.indexOf("/") + 1);
  // A dated copy beside the model itself is the same one twice: only the model is listed, unless the copy is in use.
  const plain = (id: string) => bare(id).replace(/[.]/g, "-");
  const everyBase = models.filter((m) => m.variantOf === undefined);
  const copies = new Set(everyBase.filter((m) => m.id !== currentBase && everyBase.some((o) => o.label === m.label && o.detail === m.detail && DATED.test(plain(m.id)) && plain(m.id).replace(DATED, "") === plain(o.id))));
  const baseModels = everyBase.filter((m) => !copies.has(m));
  const modes = models.filter((m) => m.variantOf?.model === currentBase);
  const known = baseModels.some((m) => m.signedIn === true);
  const ready = known ? baseModels.filter((m) => m.signedIn === true || m.id === currentBase) : baseModels;
  // Of each model's versions the menu itself lists the newest; the older ones are under "More models". Of one name twice the
  // longer id (a dated copy beside its plain one) says it there, without the maker's word before it where the rest tells them apart.
  const newest = newestOfEach(ready);
  const makers = new Set(baseModels.filter((m) => !known || m.signedIn === true).map((m) => m.detail));
  const apart = (m: MenuModel): string | undefined => {
    const twins = baseModels.filter((o) => o !== m && o.label === m.label && o.detail === m.detail);
    if (twins.every((o) => m.id.length < o.id.length)) return undefined;
    return twins.some((o) => bare(o.id) === bare(m.id)) ? m.id : bare(m.id);
  };
  // The menu lists the first few: the one in use, then by strength.
  const inUse = ready.find((m) => m.id === currentBase);
  const first = [...(inUse !== undefined ? [inUse] : []), ...ready.filter((m) => newest.has(m.id) && m !== inUse).sort((a, b) => sizeOf(a.label) - sizeOf(b.label))].slice(0, MAIN_MODELS);
  const detailOf = (m: MenuModel) => [newest.has(m.id) ? undefined : apart(m), m.endsOn === undefined ? undefined : modelEnds(m.endsOn)].filter((x) => x !== undefined).join(" · ");
  const item = (m: MenuModel) => ({
    id: m.id,
    label: shortName(m.label),
    ...(detailOf(m) !== "" ? { detail: detailOf(m) } : {}),
    // Whose model it is, where the list has more than one maker's.
    ...(m.detail !== undefined && makers.size > 1 ? { tag: m.detail } : {}),
    checked: m.id === currentBase,
    onPick: () => onChange({ model: m.id, effort }),
  });
  const word = find.trim().toLowerCase();
  const rest = word !== ""
    ? baseModels.filter((m) => `${m.label} ${m.detail ?? ""} ${m.id}`.toLowerCase().includes(word)).slice(0, FOUND_MODELS)
    : (all ? baseModels : ready).filter((m) => !first.includes(m));
  const hidden = known && !all && word === "" ? baseModels.length - ready.length : 0;
  const effortNow = effort ?? defaultEffort;
  return [
    { items: first.map(item) },
    ...(efforts.length > 0
      ? [{
          items: [{
            id: "effort",
            label: W.effort,
            ...(effortNow !== undefined ? { value: effortName(effortNow) } : {}),
            submenu: {
              label: W.effort,
              intro: W.effortIntro,
              sections: [{
                items: efforts.map((e) => ({
                  id: `effort-${e}`,
                  label: effortName(e),
                  ...(e === defaultEffort ? { tag: W.effortDefault } : EFFORT_WORDS[e]?.tag !== undefined ? { tag: EFFORT_WORDS[e]!.tag!, tagWaits: true } : {}),
                  checked: e === effortNow,
                  onPick: () => onChange({ model, effort: e }),
                })),
              }],
            },
          }],
        }]
      : []),
    ...(modes.length > 0
      ? [{
          items: [{
            id: "speed",
            label: W.speed,
            value: modes.find((m) => m.id === model)?.variantOf?.label ?? W.standardSpeed,
            submenu: {
              label: W.speed,
              sections: [{
                items: [
                  { id: `speed-${currentBase}`, label: W.standardSpeed, checked: model === currentBase, onPick: () => onChange({ model: currentBase, effort }) },
                  ...modes.map((m) => ({ id: `speed-${m.id}`, label: m.variantOf!.label, checked: m.id === model, onPick: () => onChange({ model: m.id, effort }) })),
                ],
              }],
            },
          }],
        }]
      : []),
    ...(baseModels.length > first.length
      ? [{
          items: [{
            id: "more-models",
            label: W.moreModels,
            submenu: {
              label: W.moreModels,
              find: { label: W.findModel, value: find, onChange: onFind },
              sections: [{
                items: [
                  ...rest.map(item),
                  ...(hidden > 0 ? [{ id: "all-models", label: W.allModels(hidden), action: true, stays: true, onPick: onAll }] : []),
                ],
              }],
            },
          }],
        }]
      : []),
  ];
}
