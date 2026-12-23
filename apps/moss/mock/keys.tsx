// The iPad's keyboard in the mockup. With one attached: the shortcuts work, and holding Command shows them (as iPadOS does), the focus
// is drawn by the window itself. Without one: a field that takes the focus brings up the on-screen keyboard, and the window makes room.
import { useEffect, useState } from "react";
import type { Setup } from "./stage";

const HOLD_MS = 700;
const SHORTCUTS: { title: string; rows: [keys: string, what: string][] }[] = [
  { title: "MOSS", rows: [["⌘ N", "New bot"], ["⌘ F", "Search bots"], ["⌘ ,", "Settings"]] },
  { title: "Bots", rows: [["⌘ 1 … 9", "Go to a bot"], ["↑  ↓", "The bot above or below"], ["⌥ ↑  ⌥ ↓", "Move the bot"]] },
  { title: "Message", rows: [["Return", "Send"], ["⇧ Return", "New line"], ["esc", "Close"]] },
];
const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** What the page round this one said last: it may say it before this part is drawn. */
let said: Setup | undefined;
const press = (selector: string): void => document.querySelector<HTMLElement>(selector)?.click();

export function startKeys(does: { settings: () => void }): void {
  window.addEventListener("mock:setup", (e) => { said = (e as CustomEvent<Setup>).detail; });
  window.addEventListener("keydown", (e) => {
    // A browser keeps some of Command's keys for itself, so Control does the same here.
    if (said?.keyboard === false || e.altKey || !(e.metaKey || e.ctrlKey)) return;
    const n = Number(e.key);
    if (e.key === "n") press('[aria-label="New bot"]');
    else if (e.key === "f") press("[data-find-open]");
    else if (e.key === ",") does.settings();
    else if (n >= 1 && n <= 9) document.querySelectorAll<HTMLElement>("[data-bot-row]")[n - 1]?.click();
    else return;
    e.preventDefault();
  }, true);
}

const takesWords = (e: Element | null): boolean => e !== null && e.matches("textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit])");

export function Keys() {
  const [setup, setSetup] = useState<Setup | undefined>(said);
  const [held, setHeld] = useState(false);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    let hold: ReturnType<typeof setTimeout> | undefined;
    const take = (): void => setSetup(said);
    const down = (e: KeyboardEvent): void => { clearTimeout(hold); if (e.key === "Meta") hold = setTimeout(() => setHeld(true), HOLD_MS); else setHeld(false); };
    const up = (): void => { clearTimeout(hold); setHeld(false); };
    const focus = (): void => { setTimeout(() => setTyping(takesWords(document.activeElement)), 0); };
    window.addEventListener("mock:setup", take);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", up);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", focus);
    focus();
    take();
    return () => {
      clearTimeout(hold);
      window.removeEventListener("mock:setup", take);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", up);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", focus);
    };
  }, []);
  const touch = setup?.keyboard === false && typing;
  useEffect(() => { document.documentElement.toggleAttribute("data-typing", touch); }, [touch]);
  if (setup === undefined) return null;
  if (setup.keyboard) return held || setup.shortcuts ? (
    <div className="mock-shortcuts" role="dialog" aria-label="Keyboard shortcuts">
      {SHORTCUTS.map((group) => (
        <section key={group.title}>
          <h2>{group.title}</h2>
          <dl>{group.rows.map(([keys, what]) => <div key={what}><dt>{what}</dt><dd>{keys}</dd></div>)}</dl>
        </section>
      ))}
    </div>
  ) : null;
  return touch ? (
    <div className="mock-keyboard" aria-hidden="true" onPointerDown={(e) => e.preventDefault()}>
      {ROWS.map((row) => <div key={row}>{[...row].map((key) => <span key={key}>{key}</span>)}</div>)}
      <div><span className="is-wide">123</span><span className="is-space" /><button type="button" className="is-wide" tabIndex={-1} onClick={() => (document.activeElement as HTMLElement | null)?.blur()}>Hide</button></div>
    </div>
  ) : null;
}
