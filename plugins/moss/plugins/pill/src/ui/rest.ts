// The pill is on the screen only once the person calls it (the owner, 2026-12-30: "the bottom chat phill the black one it's always
// visible"). They call it with a four-finger tap or its line in the menu bar or tray; it goes the same way, with Escape, and by itself
// `LEFT_MS` after it was left: the pointer isn't on it, the caret isn't in it, and nothing typed or waiting is in it. What was begun
// stays in the field (the part lives on while its window is hidden). With "Keep the message pill on the screen" on, none of this holds.
import { useEffect, useState } from "react";
import type { PluginApi } from "@waifucave/moss-plugin-sdk";

/** How long after it was left it goes by itself. */
export const LEFT_MS = 6_000;
/** The plugin's own switch (moss.json). */
export const KEEP_SETTING = "keepOnScreen";

/** Whether the person wants the pill kept on the screen; undefined until it is known. One that can't be read counts as off. */
export function useKeep(settings: Pick<PluginApi["settings"], "get" | "watch"> | undefined): boolean | undefined {
  const [keep, setKeep] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (settings === undefined) { setKeep(false); return; }
    let live = true;
    const read = () => void settings.get(KEEP_SETTING).then((v: unknown) => { if (live) setKeep(v === true); }, () => { if (live) setKeep((now) => now ?? false); });
    read();
    const off = settings.watch(KEEP_SETTING, read);
    return () => { live = false; off(); };
  }, [settings]);
  return keep;
}

/** Calls `leave` once the pill was left for `LEFT_MS`; `left` says whether it is left now. */
export function useLeaves(leave: (() => void) | undefined, left: boolean): void {
  useEffect(() => {
    if (leave === undefined || !left) return;
    const timer = setTimeout(leave, LEFT_MS);
    return () => clearTimeout(timer);
  }, [leave, left]);
}
