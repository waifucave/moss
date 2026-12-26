import { windowText } from "../window-text";
// The person's round button at the strip's foot, and the small menu it opens: where the bots run, the engine's notices, the Plugins
// page and Settings. How many notices are unseen is in the button's words (the bell shows it), and it wears a bolt while the environment that
// runs the bots can't be reached.
import { useRef, useState, type KeyboardEvent } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { Beside } from "./Beside";
import { pausedWords } from "./BotTip";
import { Notices } from "./Notices";
import { NOTICE_WORDS, type MossView } from "../../shared/view";

export function Person(props: { view: MossView; page?: "plugins" | "settings"; onPage: (page: "plugins" | "settings") => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const run = props.view.botsRun, unseen = props.view.notices?.unseen ?? 0;
  const go = (page: "plugins" | "settings"): void => { setOpen(false); props.onPage(page); };
  /** The arrow keys go through the menu's rows. */
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".nav-item")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
  };
  const said = [windowText("moss.bots.you"), ...(unseen > 0 ? [NOTICE_WORDS.unseen.replace("{}", String(unseen))] : []), ...(run?.state === "paused" ? [pausedWords(run)] : [])].join(", ");
  return (
    <>
      <button type="button" ref={button} className={`rail-button person${props.page !== undefined || open ? " is-on" : ""}`} aria-label={said} title={windowText("moss.bots.settingsAndPlugins")} aria-haspopup="dialog" aria-expanded={open} data-person onClick={() => setOpen((o) => !o)}>
        <span className="person__mark"><MossIcon name="account" size={22} /></span>
        <kbd className="key-hint" aria-hidden="true">,</kbd>
        {run?.state === "paused" ? <span className="person__bolt" aria-hidden="true" data-paused-mark><MossIcon name="bolt" size={12} /></span> : null}
      </button>
      {open ? (
        <Beside label={windowText("moss.bots.you")} from="bottom" className="person-menu" opener={() => button.current} onClose={() => setOpen(false)}>
          <div className="person-menu__rows" onKeyDown={onKey}>
            {run !== undefined ? (
              <p className="list__bots-run" data-bots-run={run.state} role="status">
                {run.state === "running" ? (run.name === undefined ? windowText("moss.bots.named.runningElsewhere") : windowText("moss.bots.named.runningOn", { name: run.name })) : pausedWords(run)}
                {run.state === "paused" ? (
                  <HelpMark
                    label={windowText("moss.bots.aboutYourPausedBots")}
                    text={`Your bots carry on here as soon as ${run.name ?? "that environment"} is back. To run them here instead, make this environment the main one in a terminal with \`moss device main set\`, naming this environment.`}
                  />
                ) : null}
              </p>
            ) : null}
            {props.view.notices !== undefined ? <Notices notices={props.view.notices} /> : null}
            <button type="button" className={`nav-item${props.page === "plugins" ? " is-on" : ""}`} onClick={() => go("plugins")}>
              <MossIcon name="grid" size={17} />
              {windowText("moss.bots.plugins")}
            </button>
            <button type="button" className={`nav-item account${props.page === "settings" ? " is-on" : ""}`} onClick={() => go("settings")}>
              <MossIcon name="gear" size={17} />
              {windowText("moss.bots.settings")}
            </button>
          </div>
        </Beside>
      ) : null}
    </>
  );
}
