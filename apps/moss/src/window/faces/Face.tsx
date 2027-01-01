// A bot's living face (spec §6.9) as MOSS draws it. The kit and the canvas moved into the plugin SDK (revision 20, §9.5), so
// MOSS and any plugin draw the same face; what stays here is MOSS's: the mood in words in the bot list (MoodWords).
import { FaceCanvas, faceMotion, type Mood } from "@waifucave/moss-plugin-sdk/ui/faces";
import { MOOD_WORDS } from "../../shared/view";
import { statusPhrase } from "@waifucave/moss-protocol/status-line";
import { stepWords } from "@waifucave/moss-plugin-sdk/ui";
import type { BotFace } from "../../shared/view";

/** Whether faces hold still (the renders; the system's reduced-motion setting is the kit's own default otherwise). */
export { faceMotion };

// The header, list and turn dots share the display's frame slots.
export const ACTIVE_FPS = 24;
faceMotion.activeFps = ACTIVE_FPS;
// A bot that thinks or works moves slowly, for minutes, over the soft edge of its conversation: half the pictures, and nobody sees a difference.
export const STEADY_FPS = ACTIVE_FPS / 2;
faceMotion.steadyFps = STEADY_FPS;

export function Face(props: { name: string; face?: BotFace; mood: Mood; size: number; /** Its longest side, for faces in one column. */ body?: number; surface?: "list" | "page" | "header" }) {
  return <FaceCanvas {...props} />;
}

/** The mood in words for a bot row: one short phrase. While a turn runs it is what the bot is doing, in the status
 *  line's plain words without the detail ("Reading a file"); a tool's wire name is never shown. */
export function MoodWords(props: { mood: Mood; tool?: string }) {
  const phrase = statusPhrase({ state: props.mood, ...(props.tool !== undefined ? { tool: props.tool } : {}) }), words = phrase === undefined ? MOOD_WORDS[props.mood] : stepWords(phrase);
  return <span className={`mood mood--${props.mood}`} data-mood-words={props.mood}>{words}</span>;
}
