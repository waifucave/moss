// What the Screen viewing row of both apps says while a Mac's permission is missing and the person has pressed Allow…, or macOS's list has an entry
// that gives nothing: what to do in the list, and whether the button that shows MOSS Screen is there.
import { S } from "./strings";

export interface ScreenGuide {
  line: string;
  hint: string;
}

/** `pressed`: the person pressed Allow… a moment ago. Nothing on Windows and Linux, or once both permissions are there. */
export function screenGuide(g: { available: boolean; screenRecording: boolean; accessibility: boolean; os?: string; entry?: "off" | "older" }, pressed: boolean): ScreenGuide | undefined {
  if (!g.available || g.os !== undefined || (g.screenRecording && g.accessibility)) return undefined;
  if (g.entry === "older") return { line: S.screenOlder, hint: S.screenOlderHow };
  if (!pressed) return undefined;
  if (g.entry === "off") return { line: S.screenOff, hint: S.screenOffOlder };
  return g.screenRecording ? undefined : { line: S.screenSwitchOn, hint: S.screenNotListed };
}
