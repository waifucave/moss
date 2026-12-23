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

/** The most matches the field of "More models" lists at once. */
const FOUND_MODELS = 60;

/** What each effort level a provider names means, in one line. */
export const EFFORT_WORDS: Readonly<Record<string, { name: string; detail: string; tag?: string }>> = {
  none: { name: "None", detail: "Answers without thinking first" },
  minimal: { name: "Minimal", detail: "Hardly any thinking, for small clear requests" },
  low: { name: "Low", detail: "Quick, for simple changes" },
  medium: { name: "Medium", detail: "Balances speed and care" },
  high: { name: "High", detail: "Thinks before each step, for harder work" },
  xhigh: { name: "Extra high", detail: "Thinks much longer, for problems with many parts" },
  max: { name: "Max", detail: "All the thinking the model has; the slowest", tag: "Uses the most" },
};
/** An effort level's name: ours for the ones known, the provider's own word with a capital for any other. */
export const effortName = (effort: string): string => EFFORT_WORDS[effort]?.name ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;

const W = {
  effort: "Effort",
  effortIntro: "More effort thinks longer and answers better; it also takes longer and uses more of your plan.",
  effortDefault: "Default",
  speed: "Speed",
  standardSpeed: "Standard",
  moreModels: "More models",
  findModel: "Find a model",
  allModels: (n: number) => `Show all models (${n} more)`,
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
  const baseModels = models.filter((m) => m.variantOf === undefined);
  const currentBase = models.find((m) => m.id === model)?.variantOf?.model ?? model;
  const modes = models.filter((m) => m.variantOf?.model === currentBase);
  const known = baseModels.some((m) => m.signedIn === true);
  const ready = known ? baseModels.filter((m) => m.signedIn === true || m.id === currentBase) : baseModels;
  // Of each model's versions the menu itself lists the newest; the older ones are under "More models". One name twice (a dated id beside
  // its plain one) says its id there.
  const newest = newestOfEach(ready);
  const makers = new Set(baseModels.filter((m) => !known || m.signedIn === true).map((m) => m.detail));
  const twice = new Set(baseModels.filter((m, i) => baseModels.some((o, j) => j !== i && o.label === m.label && o.detail === m.detail)).map((m) => m.id));
  // The menu lists the first few: the one in use, then by strength.
  const inUse = ready.find((m) => m.id === currentBase);
  const first = [...(inUse !== undefined ? [inUse] : []), ...ready.filter((m) => newest.has(m.id) && m !== inUse).sort((a, b) => sizeOf(a.label) - sizeOf(b.label))].slice(0, MAIN_MODELS);
  const detailOf = (m: MenuModel) => [...(twice.has(m.id) && !newest.has(m.id) ? [m.id] : []), ...(m.endsOn !== undefined ? [modelEnds(m.endsOn)] : [])].join(" · ");
  const item = (m: MenuModel) => ({
    id: m.id,
    label: m.label,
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
                  ...(EFFORT_WORDS[e] !== undefined ? { detail: EFFORT_WORDS[e]!.detail } : {}),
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
