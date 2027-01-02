// The window's own keys, the same set as on an iPad with a keyboard: Cmd (Ctrl on Windows and Linux) with 1 to 9 opens the bot at that
// place, Alt with the arrows the one before or after, N makes a bot, K or F searches, the comma opens Settings, and Escape closes what is open. Holding
// Cmd shows the letters on the strip's own buttons. Typing with the focus nowhere goes to the message box. Quit and close stay main's (main/app-menu.ts).
import { useEffect, useRef, useState } from "react";

export interface WindowKeys {
  /** A dialog, the guide or the start page has the window: none of these keys is this window's now. */
  away: boolean;
  /** The bots in the order they are drawn, and the open one. */
  bots: readonly string[]; bot: string | undefined;
  onBot: (id: string) => void; onNew: () => void; onFind: () => void; onSettings: () => void;
  /** Closes the strip on the right, then goes back from a file to the chat; undefined while there is neither. */
  onClose: (() => void) | undefined;
  /** The file in front closes on W, and Ctrl with Tab goes through the open ones; undefined while there is none. */
  onCloseTab?: (() => void) | undefined; onNextTab?: ((by: 1 | -1) => void) | undefined;
}

/** How long Cmd is held before the letters show, so a quick chord doesn't flash them. */
export const HOLD_MS = 350;
export const MAC = navigator.platform.startsWith("Mac");
/** What closes by itself on Escape, before the strip does. */
const OPEN = "[role=dialog], [role=menu], .bell__list, .rows.is-moving";
const EDITS = "input, textarea, select, [contenteditable]";
export const messageBox = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>(".conversation [data-composer] textarea");

export function useWindowKeys(keys: WindowKeys): boolean {
  const now = useRef(keys);
  now.current = keys;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drop = (): void => { clearTimeout(timer); setHeld(false); };
    const down = (e: KeyboardEvent): void => {
      const k = now.current, at = e.target instanceof Element ? e.target : document.body;
      // Another computer's screen takes every key that is pressed in it.
      if (k.away || e.defaultPrevented || e.isComposing || e.keyCode === 229 || at.closest("[data-take-over-keys]") !== null) return;
      const main = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (e.key === (MAC ? "Meta" : "Control")) {
        clearTimeout(timer);
        if (!e.altKey && !e.shiftKey) timer = setTimeout(() => setHeld(true), HOLD_MS);
        return;
      }
      clearTimeout(timer);
      const take = (act: () => void): void => { e.preventDefault(); e.stopPropagation(); act(); };
      if (e.key === "Tab" && e.ctrlKey && !e.metaKey && !e.altKey && k.onNextTab !== undefined) { const next = k.onNextTab, by = e.shiftKey ? -1 : 1; take(() => next(by)); return; }
      if (main && !e.altKey && !e.shiftKey) {
        // By the key's place: the digits need Shift on some keyboards.
        const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
        const id = digit === undefined ? undefined : k.bots[Number(digit) - 1];
        if (id !== undefined) take(() => k.onBot(id));
        else if (e.key.toLowerCase() === "n") take(k.onNew);
        else if (["k", "f"].includes(e.key.toLowerCase())) take(k.onFind);
        else if (e.key === ",") take(k.onSettings);
        else if (e.key.toLowerCase() === "w" && k.onCloseTab !== undefined) take(k.onCloseTab);
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      if (e.key === "Escape") {
        // A private request handles Escape on its form. Don't stop the bot or close the side panel first.
        if (at.closest("[data-secret-card]") !== null || document.querySelector(OPEN) !== null) return;
        // The message box stops a turn itself; from anywhere else Escape presses the Stop that is shown.
        const stop = at === messageBox() ? null : document.querySelector<HTMLButtonElement>(".conversation:not([hidden]) [data-stop]");
        if (k.onClose !== undefined) take(k.onClose);
        else if (stop !== null) take(() => stop.click());
        return;
      }
      if (e.altKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        // On a face these move the bot itself; in words, the cursor by a paragraph.
        if (at.closest("[data-bot-row]") !== null || (at.matches(EDITS) && (at !== messageBox() || messageBox()?.value !== ""))) return;
        const to = k.bots[k.bots.indexOf(k.bot ?? "") + (e.key === "ArrowUp" ? -1 : 1)];
        take(() => { if (to !== undefined) k.onBot(to); });
        return;
      }
      // Typing with the focus on nothing that takes words. The key itself then lands in the box.
      if (e.altKey || (e.key.length !== 1 && e.key !== "Dead") || at.closest(`${EDITS}, [role=dialog], [role=menu]`) !== null) return;
      if (e.key === " " && at.closest("button, a, [tabindex]") !== null) return;
      messageBox()?.focus();
    };
    const up = (e: KeyboardEvent): void => { if (e.key === (MAC ? "Meta" : "Control")) drop(); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", drop);
    return () => { drop(); window.removeEventListener("keydown", down, true); window.removeEventListener("keyup", up, true); window.removeEventListener("blur", drop); };
  }, []);
  return held && !keys.away;
}
