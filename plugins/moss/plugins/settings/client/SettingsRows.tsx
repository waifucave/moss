import { listedWords } from "./listed-words";
// The settings as rows of the window's search and the composer's menu (`WindowAction`): each page, each setting of this environment on the page that
// shows it, and the switch between light and dark, which is done at the press. The shell draws the settings' entry with `onActions` for it: nothing
// shows, and the rows are handed over, again whenever a setting changed.
import { windowLanguage, useCore, useSpotEntries } from "@waifucave/moss-plugin-sdk/ui";
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ListedSetting } from "./door";
import { SECTION_ICONS } from "./icons";
import { fieldText } from "./local";
import { placeOf } from "./places";
import { INDEX, SECTIONS } from "./SettingsModal";
import { S } from "./strings";
import { IconMoon, IconSun } from "./icons";

// The system's look, listened to once for the page and told to all its rows together: a browser says a change to each listener by itself, so
// a page of many windows (the gallery's) would draw once for each of them, one after another, until React stops it.
const DARK = "(prefers-color-scheme: dark)";
const rowsTold = new Set<() => void>();
let system: MediaQueryList | undefined;
const tellRows = () => { for (const tell of [...rowsTold]) tell(); };
const systemDark = (): boolean => globalThis.matchMedia?.(DARK).matches === true;
function onSystem(tell: () => void): () => void {
  if (rowsTold.size === 0) {
    system = globalThis.matchMedia?.(DARK);
    system?.addEventListener?.("change", tellRows);
  }
  rowsTold.add(tell);
  return () => {
    rowsTold.delete(tell);
    if (rowsTold.size > 0) return;
    system?.removeEventListener?.("change", tellRows);
    system = undefined;
  };
}

type Go = (route: { route: string; params: Record<string, string> }) => void;

/** What is set, where a word says it. */
function valueOf(e: ListedSetting): string | undefined {
  if (typeof e.value === "boolean") return e.value ? S.on : S.off;
  return e.choices?.find((c) => c.value === e.value)?.title;
}

/** The rows of the settings, as a pure list: the pages, then each setting that has a page in this app. */
export function settingRows(entries: readonly ListedSetting[], extra: readonly { id: string; title: string }[], go: Go): WindowAction[] {
  const to = (section: string, item?: string) => () => go({ route: "settings", params: { section, ...(item === undefined ? {} : { item }) } });
  const icon = (section: string) => { const Icon = (SECTION_ICONS as Partial<Record<string, () => React.ReactNode>>)[section]; return Icon === undefined ? {} : { icon: <Icon /> }; };
  const names = new Map<string, string>([...SECTIONS.map((s) => [s, S.section[s]] as const), ...extra.map((x) => [x.id, x.title] as const)]);
  const pages = [...names].map(([id, title]): WindowAction => ({ id: `setting-page:${id}`, title, about: S.title, setting: true, words: ["settings", ...((INDEX as Partial<Record<string, string[]>>)[id] ?? [])], ...icon(id), run: to(id) }));
  const rows = entries.flatMap((entry): WindowAction[] => {
    const e = listedWords(entry);
    const place = placeOf(e.id, "code", e.section);
    const title = names.get(place !== undefined && "page" in place ? place.page : "");
    if (place === undefined || !("page" in place) || title === undefined) return [];
    const value = valueOf(e);
    return [{ id: `setting:${e.id}`, title: e.title, about: title, setting: true, words: ["settings", ...(e.choices ?? []).map((c) => c.title)], ...(value === undefined ? {} : { value }), ...icon(place.page), run: to(place.page, e.id) }];
  });
  return [...pages, ...rows];
}

export function SettingsRows({ navigate, onActions }: { navigate?: Go; onActions: (actions: WindowAction[]) => void }) {
  const core = useCore();
  const [entries, setEntries] = useState<readonly ListedSetting[]>([]);
  const [look, setLook] = useState<"light" | "dark" | "system" | undefined>(undefined);
  const [n, setN] = useState(0);
  const added = useSpotEntries("settings.section").entries.map((e) => ({ id: `${e.pluginId}#${e.id}`, title: fieldText(e.fields?.title) ?? e.pluginId }));
  useEffect(() => core?.on("moss.settings.invalidate", () => setN((x) => x + 1)), [core]);
  useEffect(() => {
    if (core === undefined) return;
    let live = true;
    const call = core.call as (m: string, p: unknown) => Promise<unknown>;
    void call("settings.list", {}).then((r) => { if (live) setEntries((r as { computers?: { self?: boolean; entries?: ListedSetting[] }[] }).computers?.find((c) => c.self)?.entries ?? []); }, () => undefined);
    void call("ui.settings", {}).then((r) => { if (live) setLook((r as { appearance?: typeof look }).appearance ?? "system"); }, () => undefined);
    return () => { live = false; };
  }, [core, n]);
  // Where the look is the system's, it changes with it.
  const darkNow = useSyncExternalStore(onSystem, systemDark);
  const latest = useRef({ navigate, onActions });
  latest.current = { navigate, onActions };
  const key = JSON.stringify([entries, added, look, darkNow, windowLanguage()]);
  useEffect(() => {
    const go: Go = (route) => latest.current.navigate?.(route);
    const dark = look === "dark" || (look !== "light" && darkNow);
    const to = dark ? "light" : "dark";
    latest.current.onActions([
      ...(look === undefined ? [] : [{
        id: "look", name: "appearance", title: dark ? S.switchToLight : S.switchToDark, about: S.switchLook, words: ["theme", "appearance", "light", "dark"], icon: dark ? <IconSun /> : <IconMoon />,
        run: () => { setLook(to); void (core!.call as (m: string, p: unknown) => Promise<unknown>)("ui.set", { patch: { appearance: to } }).then(() => undefined, () => setN((x) => x + 1)); },
      }]),
      ...settingRows(entries, added, go),
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => latest.current.onActions([]), []);
  return null;
}
