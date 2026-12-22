// Where macOS's two permissions (or, on a Wayland desktop, whether it kept the person's choice in its own dialog) for watching and driving this computer's screen from another device stand, with one button. They belong
// to MOSS Screen, the small program that shares the screen; the engine reads them (`screen.permissions`, which never raises a prompt)
// and asks macOS for them only when the person presses Allow… (`screen.ask`). Nothing is asked by this row opening. The sentences are
// this row's; an engine without the calls, or no core to ask, draws nothing.
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useId, useState } from "react";
import { screenGuide } from "./screen-guide";
import { S } from "./strings";

interface ScreenGrants {
  available: boolean;
  reason?: string;
  screenRecording: boolean;
  accessibility: boolean;
  /** Said by a Windows or Linux computer, which has no macOS grants (a Mac says neither). */
  os?: "windows" | "linux";
  session?: "x11" | "wayland";
  /** macOS's list has MOSS Screen, switched off or as an older copy. */
  entry?: "off" | "older";
}

/** How often the grants are read again after a press, while macOS's prompt may still be waiting for the person, and how many times. */
export const SCREEN_POLL_MS = 3_000;
export const SCREEN_POLL_MAX = 40;

/** The state line for what is allowed. */
export function screenStateLine(g: ScreenGrants): string {
  if (g.os === "windows" && g.available) return S.screenWindows;
  if (g.os === "linux" && g.available && g.session === "x11") return S.screenX11;
  if (g.os === "linux" && g.session === "wayland" && g.available) {
    if (!g.screenRecording) return S.screenWaylandAsk;
    return g.accessibility ? S.screenWaylandAllowed : S.screenWaylandWatchOnly;
  }
  if (!g.available) return S.screenUnavailable(g.reason);
  if (!g.screenRecording) return S.screenRecordingOff;
  if (!g.accessibility) return S.screenAccessibilityOff;
  return S.screenAllowed;
}

/** Whether the row offers Allow…: on a Mac while a grant is off, on a Wayland desktop until it kept the choice. Windows and X11 have nothing to allow. */
export function screenOffersAllow(g: ScreenGrants): boolean {
  if (!g.available) return false;
  if (g.os === undefined) return !(g.screenRecording && g.accessibility);
  return g.os === "linux" && g.session === "wayland" && !g.screenRecording;
}

/** `call` is the entry's door to the core (`screen.permissions`, `screen.ask`): the row reads nothing of its own, so it also draws in a page with no mounted entry. */
export function ScreenRow({ call: ask }: { call: (method: string, params?: Record<string, unknown>) => Promise<unknown> }) {
  const id = useId();
  const [grants, setGrants] = useState<ScreenGrants | undefined>(undefined);
  const [polls, setPolls] = useState(0);
  const [note, setNote] = useState<string | undefined>(undefined);
  const call = (m: string, p: Record<string, unknown> = {}): Promise<ScreenGrants> => ask(m, p) as Promise<ScreenGrants>;
  useEffect(() => {
    const refresh = () => { void call("screen.permissions", { fresh: true }).then(g => { setGrants(g); setNote(undefined); }, () => undefined); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  // After a press the person may still be at macOS's prompt: read again for a while, then stop.
  useEffect(() => {
    if (polls === 0 || polls > SCREEN_POLL_MAX) return;
    if (grants?.screenRecording === true && (grants.accessibility || grants.session === "wayland")) return;
    const t = setTimeout(() => {
      void call("screen.permissions", { fresh: true }).then(g => { setGrants(g); setNote(undefined); }, () => undefined);
      setPolls(polls + 1);
    }, SCREEN_POLL_MS);
    return () => clearTimeout(t);
  }, [polls, grants]);
  if (grants === undefined) return null;
  const guide = screenGuide(grants, polls > 0 && polls <= SCREEN_POLL_MAX);
  const allowed = grants.available && grants.screenRecording && grants.accessibility;
  const show = (): void => {
    setPolls(1);
    void call("screen.ask", { byHand: true }).then(setGrants, () => setNote(S.screenAskFailed));
  };
  const press = (): void => {
    setNote(undefined);
    setPolls(1);
    void call("screen.ask").then(setGrants, () => setNote(S.screenAskFailed));
  };
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id} data-item="screen" data-screen={allowed ? "allowed" : grants.available ? "needs" : "unavailable"}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.screen}<HelpMark text={grants.os === undefined ? S.screenDetail : S.screenDetailPlain} /></span>
        <span className="cl-settings__detail" data-screen-state>{guide?.line ?? screenStateLine(grants)}</span>
        {guide !== undefined ? <span className="cl-settings__detail" data-screen-hint>{guide.hint}</span> : null}
        {note !== undefined ? <span className="cl-settings__detail" role="status">{note}</span> : null}
      </div>
      <div className="cl-settings__control">
        {guide === undefined && screenOffersAllow(grants) ? <button type="button" className="cl-settings__button" data-screen-button onClick={press}>{S.screenAllow}</button> : null}
        {guide !== undefined ? <button type="button" className="cl-settings__button" data-screen-show onClick={show}>{S.screenShow}</button> : null}
      </div>
    </div>
  );
}
