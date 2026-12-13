// Where macOS's two permissions for sharing this computer's screen with the person's phone and other computers stand, with one button.
// They belong to MOSS Screen, the small program that shares the screen. The engine reads them (`screen.permissions`: never a prompt) and asks
// macOS for them only when the person presses Allow… (`screen.ask`, right after their own click). Opening Settings asks nothing. An engine
// without the calls draws nothing.
import { useCallback, useEffect, useState } from "react";
import type { ScreenGrantsRow } from "../../shared/view";
import { bridge } from "../bridge";

/** How often the grants are read again after a press, while macOS's prompt may still be waiting for the person, and how many times. */
export const SCREEN_POLL_MS = 3_000;
export const SCREEN_POLL_MAX = 40;

/** The state line for what is allowed. */
export function screenStateLine(g: ScreenGrantsRow): string {
  if (!g.available) return g.reason === undefined || g.reason === "" ? "Not available on this computer yet" : `Not available on this computer yet: ${g.reason}`;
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
    return true;
  }, []);
  useEffect(() => { void bridge().screenGrants().then(take, () => undefined); }, [take]);
  // After a press the person may still be at macOS's prompt: read again for a while, then stop.
  useEffect(() => {
    if (polls === 0 || polls > SCREEN_POLL_MAX) return;
    if (grants?.screenRecording === true && grants.accessibility) return;
    const t = setTimeout(() => {
      void bridge().screenGrants().then(take, () => undefined);
      setPolls(polls + 1);
    }, SCREEN_POLL_MS);
    return () => clearTimeout(t);
  }, [polls, grants, take]);
  if (grants === undefined) return null;
  const allowed = grants.available && grants.screenRecording && grants.accessibility;
  const press = async (): Promise<void> => {
    setNote(undefined);
    try {
      if (take(await bridge().askScreenGrants())) setPolls(1);
      else setNote("The engine didn't answer. Try again in a moment.");
    } catch { setNote("The engine didn't answer. Try again in a moment."); }
  };
  return (
    <section className="settings-section" data-settings="screen" data-screen={allowed ? "allowed" : grants.available ? "needs" : "unavailable"}>
      <h2>Screen viewing from your phone</h2>
      <p className="muted small ma2-note">Lets your phone and your other computers watch and control this computer's screen. macOS asks for two permissions, both for MOSS Screen.</p>
      <p data-screen-state>{screenStateLine(grants)}</p>
      {grants.available && !allowed ? <div className="ma2-pair__row"><button type="button" className="text-button" onClick={() => void press()} data-screen-button>Allow…</button></div> : null}
      {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
    </section>
  );
}
