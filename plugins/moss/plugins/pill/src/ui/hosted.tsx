// The Dispatch pill, hosted: what the manifest's `app.surface` entry names. Its bots come through its own plugin API (`bots.read`), its
// words through the SDK's user-send (`useUserSend`, under the `user.send` capability), its window through `useSurface`.
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useSpotEntries, useSurface, useSurfaceEnvironment, usePluginApi, useT, useUserSend, type EntryProps } from "@waifucave/moss-plugin-sdk/ui";
import { PillApp as PillView, PillHostContext, type PillHost } from "./host";
import { useCoalesced, type SurfaceHostApi } from "../surface/window";
import { displayText } from "@waifucave/moss-plugin-sdk/plain";
import type { PillBotMood } from "../model/targets";
import { usePillBots } from "./pill-bots";
import { useKeep } from "./rest";

/* The pill's host ---------------------------------------------------------------------------------------------------
 * The pill's bots come through its own plugin API (`bots.read`), its words through the app's user-send (the gate
 * counts them inside the window's own transient activation and refuses otherwise, §5.5: a refusal puts the words back
 * in the field). With an environment the pill manages its window; without one it draws the simple
 * Dispatch pill. What it shows per target's turn is lane D's sessions through the same `usePluginApi()`; nothing is
 * provided for it in this first cut. */

export function PillHosted({ props, tokens }: EntryProps<Record<string, unknown>>): ReactElement | null {
  const api = usePluginApi();
  const send = useUserSend();
  const t = useT();
  const live = useSurfaceEnvironment();
  const surface = useSurface();
  // Its window hears whether it rests off the screen before it hears that there is something to show.
  const keep = useKeep(api.settings);
  useEffect(() => { if (keep !== undefined) surface({ rests: !keep }); }, [keep, surface]);
  const environment = keep === undefined ? undefined : live;
  const called = keep === false && live?.called === true;
  const leave = useCallback(() => surface({ away: true }), [surface]);
  const window: SurfaceHostApi = useCoalesced(surface);
  // Once per API object, then from `bot_changed` (a list bound afresh each render looped `bot.list`: ./pill-bots).
  const rawBots = usePillBots(api);
  const [moods, setMoods] = useState<ReadonlyMap<string, PillBotMood>>(() => new Map());
  useEffect(() => {
    let live = true;
    const onActivity = (a: { subject?: { kind?: string; id?: string }; state?: string }) => {
      if (!live || a.subject?.kind !== "bots" || typeof a.subject.id !== "string" || typeof a.state !== "string") return;
      const id = a.subject.id;
      const mood = a.state as PillBotMood;
      setMoods((cur) => (cur.get(id) === mood ? cur : new Map(cur).set(id, mood)));
    };
    const off = api.activity?.watch?.("bots", onActivity as never);
    void Promise.resolve(api.activity?.list?.("bots")).then((list) => { for (const a of list ?? []) onActivity(a as never); }, () => undefined);
    return () => { live = false; off?.(); };
  }, [api]);
  const bots: PillHost["bots"] = useMemo(
    () => rawBots.map((b) => ({ ...b, ...(moods.has(b.id) ? { mood: moods.get(b.id)! } : {}) })),
    [rawBots, moods],
  );
  // The plugins' `pill.target` entries (title and handler data; the daemon runs the handler when the pill sends to one).
  const listed = useSpotEntries("pill.target").entries;
  const targets = useMemo<NonNullable<PillHost["targets"]>>(
    () => listed.flatMap((e) => { const title = fieldText(e.fields.title); return title === undefined ? [] : [{ ref: e.ref, pluginId: e.pluginId, pluginName: e.pluginName, id: e.id, title }]; }),
    [listed],
  );
  const host: PillHost = {
    bots,
    ...(targets.length > 0 ? { targets } : {}),
    send: (to, text) => (send !== undefined ? send(to, text) : Promise.reject(new Error(t("moss.pill.sendFailed")))),
    ...(environment !== undefined ? { environment, window } : {}),
    ...(called ? { leave } : {}),
    t,
  };
  if (keep === undefined) return null;
  return <PillHostContext.Provider value={host}><PillView props={props as never} tokens={tokens} /></PillHostContext.Provider>;
}

/** A spot entry's title as the manifest wrote it (a string, or words by language), cleaned to one plain line by the SDK's own
 *  cleaner; undefined when it is neither. (The pill reads nothing of another plugin: this is its own copy of the shell's.) */
function fieldText(v: unknown, lang = "en"): string | undefined {
  if (typeof v === "string") return displayText(v, 80);
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const t = v as Record<string, unknown>;
  if (typeof t.en !== "string") return undefined;
  return displayText([t[lang], t[lang.split("-")[0]!], t.en].find((x): x is string => typeof x === "string"), 80);
}
