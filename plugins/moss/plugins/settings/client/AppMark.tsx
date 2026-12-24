// An app's icon on its row in Settings (OpenSky's list): the system's own where the environment has one, else the app's first letter; the
// mouse and keyboard and the person's own browser have marks of their own.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";
import type { SettingsDoor } from "./door";

export const APP_ENTRY = "opensky:";
const MARKS: Readonly<Record<string, ReturnType<typeof iconComponent>>> = {
  "opensky:foreground": iconComponent("pointer", 20, "cl-settings-icon"),
  "opensky:browser-extension": iconComponent("window", 20, "cl-settings-icon"),
};

/** An icon stays the app's for as long as the page is open; one that isn't there is asked for again the next time. */
const held = new Map<string, string>();

export function AppMark({ door, computer, id, name }: { door: SettingsDoor; computer: string; id: string; name: string }) {
  const key = `${computer}\n${id}`;
  const Mark = MARKS[id];
  const [png, setPng] = useState(held.get(key));
  useEffect(() => {
    if (Mark !== undefined || held.has(key) || door.icon === undefined) return;
    let live = true;
    void door.icon(computer, id).then((icon) => {
      if (icon === undefined) return;
      held.set(key, icon);
      if (live) setPng(icon);
    }, () => undefined);
    return () => { live = false; };
  }, [key, door, Mark, computer, id]);
  if (png !== undefined) return <img className="cl-settings__app" alt="" src={`data:image/png;base64,${png}`} />;
  return <span className="cl-settings__app" data-tile aria-hidden="true">{Mark !== undefined ? <Mark /> : (Array.from(name).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "?").toLocaleUpperCase()}</span>;
}
