// Whose sound of a watched environment is heard: everything it plays, only the app in front there, one of the apps that play something now, or none. One button
// in the bar, which says the choice, and its menu. Only where that environment can send one app's sound; elsewhere the button is the plain switch.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { SoundChoice, SoundOf } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { FadingText, iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { useRef, useState } from "react";
import { windowText } from "./window-text";

const IconOn = iconComponent("volume", 16, "cl-screen__sound-icon");
const IconOff = iconComponent("mute", 16, "cl-screen__sound-icon");
const IconOpen = iconComponent("chevron-down", 14, "cl-screen__sound-icon");

export function SoundMenu({ on, choice, onHear, onNone, onClosed }: { on: boolean; choice: SoundChoice; onHear(of: SoundOf): void; onNone(): void; onClosed(): void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { of, apps, gone } = choice;
  const one = typeof of === "object" ? of : undefined;
  const now = !on ? windowText("moss.screen-view.ui.noSound") : of === "all" ? windowText("moss.screen-view.ui.allSound") : one === undefined ? windowText("moss.screen-view.ui.appInFrontShort")
    : gone === true ? windowText("moss.screen-view.named.soundNotOpen", { app: one.name }) : one.name;
  const item = (id: string, label: string, checked: boolean, onPick: () => void, detail?: string): MenuItem => ({ id, label, checked, onPick, ...(detail !== undefined ? { detail } : {}) });
  // The chosen app keeps its row while it plays nothing or isn't open.
  const rows = one === undefined || apps.some((a) => a.app === one.app) ? apps : [...apps, one];
  const close = (): void => { setOpen(false); onClosed(); };
  return (
    <span className="cl-screen__sound">
      <button
        ref={button} type="button" className="cl-screen__button" data-screen-sound={on ? "on" : "off"} data-sound-of={one?.app ?? (of as string)} aria-haspopup="menu" aria-expanded={open}
        aria-label={windowText("moss.screen-view.named.sound", { now })} onClick={() => setOpen(!open)}
      >
        {on && gone !== true ? <IconOn /> : <IconOff />}<FadingText className="cl-screen__sound-now" text={now} /><IconOpen />
      </button>
      {open ? (
        <div className="cl-screen__sound-menu">
          <ChoiceMenu
            label={windowText("moss.screen-view.ui.sound")} side="end" opener={button} onClose={close}
            sections={[
              { items: [item("all", windowText("moss.screen-view.ui.allSound"), on && of === "all", () => onHear("all")), item("front", windowText("moss.screen-view.ui.appInFront"), on && of === "front", () => onHear("front"))] },
              ...(rows.length === 0 ? [] : [{ title: windowText("moss.screen-view.ui.onlyOneApp"), items: rows.map((a) => item(`app:${a.app}`, a.name, on && one?.app === a.app, () => onHear(a), one?.app === a.app && gone === true ? windowText("moss.screen-view.ui.notOpen") : undefined)) }]),
              { items: [item("none", windowText("moss.screen-view.ui.noSound"), !on, onNone)] },
            ]}
          />
        </div>
      ) : null}
    </span>
  );
}
