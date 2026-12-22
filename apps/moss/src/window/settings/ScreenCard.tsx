// Where macOS's two permissions (or, on a Wayland desktop, whether it kept the person's choice in its own dialog) for sharing this computer's screen with the person's phone and other computers stand, with one button.
// They belong to MOSS Screen, the small program that shares the screen. The engine reads them (`screen.permissions`: never a prompt) and asks
// macOS for them only when the person presses Allow… (`screen.ask`, right after their own click). Opening Settings asks nothing. An engine
// without the calls draws nothing.
import { useCallback, useEffect, useState } from "react";
import type { ScreenGrantsRow } from "../../shared/view";
import { Row } from "../../../../../plugins/moss/plugins/settings/client/rows";
import { screenGuide } from "../../../../../plugins/moss/plugins/settings/client/screen-guide";
import { S } from "../../../../../plugins/moss/plugins/settings/client/strings";
import { bridge } from "../bridge";

/** How often the grants are read again after a press, while macOS's prompt may still be waiting for the person, and how many times. */
export const SCREEN_POLL_MS = 3_000;
export const SCREEN_POLL_MAX = 40;

/** The plain lines for a Windows or Linux computer (provisional words; the Settings look and the final words are L3's). */
export const SCREEN_LINE_WINDOWS = "Nothing to allow on Windows. Administrator windows and Windows' own security screens can be watched but not controlled.";
export const SCREEN_LINE_X11 = "Nothing to allow: this desktop needs no permission.";
/** Wayland: the desktop's own dialog asks someone at this computer; where the desktop keeps the choice, it asks once. */
export const SCREEN_LINE_WAYLAND_ASK = "This desktop asks someone at this environment before it can be watched. Allow… asks now, so a later watch from your phone needs no one here.";
export const SCREEN_LINE_WAYLAND_ALLOWED = "Allowed: this desktop kept your choice.";
export const SCREEN_LINE_WAYLAND_WATCH_ONLY = "Watching is allowed. Control isn't offered on this desktop.";

/** Whether the card offers Allow…: on a Mac while a grant is off, on a Wayland desktop until it kept the choice. Windows and X11 have nothing to allow. */
export function screenOffersAllow(g: ScreenGrantsRow): boolean {
  if (!g.available) return false;
  if (g.os === undefined) return !(g.screenRecording && g.accessibility);
  return g.os === "linux" && g.session === "wayland" && !g.screenRecording;
}

/** What the card is for (and, on a Mac, macOS's two permissions): behind the question mark beside its title. */
export function screenDetailLine(g: ScreenGrantsRow): string {
  if (g.os === undefined) return "Lets your phone and your other environments watch and control this environment's screen. macOS asks for two permissions, both for MOSS Screen.";
  return "Lets your phone and your other environments watch and control this environment's screen.";
}

/** The state line for what is allowed. */
export function screenStateLine(g: ScreenGrantsRow): string {
  if (g.os === "windows" && g.available) return SCREEN_LINE_WINDOWS;
  if (g.os === "linux" && g.available && g.session === "x11") return SCREEN_LINE_X11;
  if (g.os === "linux" && g.session === "wayland" && g.available) {
    if (!g.screenRecording) return SCREEN_LINE_WAYLAND_ASK;
    return g.accessibility ? SCREEN_LINE_WAYLAND_ALLOWED : SCREEN_LINE_WAYLAND_WATCH_ONLY;
  }
  if (!g.available) return g.reason === undefined || g.reason === "" ? "Not available on this environment yet" : `Not available on this environment yet: ${g.reason}`;
  if (!g.screenRecording) return "Screen Recording is off";
  if (!g.accessibility) return "Accessibility is off: viewing works, control doesn't";
  return "Allowed";
}

export function ScreenCard() {
  const [grants, setGrants] = useState<ScreenGrantsRow | undefined>(undefined);
  const [polls, setPolls] = useState(0);
  const [note, setNote] = useState<string | undefined>(undefined);
  const take = useCallback((r: ScreenGrantsRow | { waiting: true }): boolean => {
    if ("waiting" in r) return false;
    setGrants(r);
    if (r.available) setNote(undefined);
    return true;
  }, []);
  useEffect(() => {
    const refresh = () => { void bridge().screenGrants().then(take, () => undefined); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [take]);
  // After a press the person may still be at macOS's prompt: read again for a while, then stop.
  useEffect(() => {
    if (polls === 0 || polls > SCREEN_POLL_MAX) return;
    if (grants?.screenRecording === true && (grants.accessibility || grants.session === "wayland")) return;
    const t = setTimeout(() => {
      void bridge().screenGrants().then(take, () => undefined);
      setPolls(polls + 1);
    }, SCREEN_POLL_MS);
    return () => clearTimeout(t);
  }, [polls, grants, take]);
  if (grants === undefined) return null;
  const guide = screenGuide(grants, polls > 0 && polls <= SCREEN_POLL_MAX);
  const allowed = grants.available && grants.screenRecording && grants.accessibility;
  const press = async (): Promise<void> => {
    setNote(undefined);
    setPolls(1);
    try {
      if (!take(await bridge().askScreenGrants())) setNote("The engine didn't answer. Try again in a moment.");
    } catch { setNote("The engine didn't answer. Try again in a moment."); }
  };
  const show = (): void => {
    setPolls(1);
    void bridge().askScreenGrants(true).then(take, () => undefined);
  };
  return (
    <section data-settings="screen" data-screen={allowed ? "allowed" : grants.available ? "needs" : "unavailable"}>
      <Row label="Screen viewing" help={screenDetailLine(grants)} detail={guide?.line ?? screenStateLine(grants)} detailMark={{ "data-screen-state": true }}>
        {guide === undefined && screenOffersAllow(grants) ? <button type="button" className="cl-settings__button" onClick={() => void press()} data-screen-button>Allow…</button> : null}
        {guide !== undefined ? <button type="button" className="cl-settings__button" onClick={show} data-screen-show>{S.screenShow}</button> : null}
      </Row>
      {guide !== undefined ? <p className="cl-settings__note" data-screen-hint>{guide.hint}</p> : null}
      {note !== undefined ? <p className="cl-settings__note" role="status">{note}</p> : null}
    </section>
  );
}
