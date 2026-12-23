// A bot's face in the strip, as the iPhone's draws it (FaceAnimator's `fit`): every body, tall or wide, is 40 points at its longest,
// so ten bots stand in one even column. And where a dot sits on that body, a little over its edge (HostRail's `dot`).
import { useMemo } from "react";
import { makeBot } from "@waifucave/moss-plugin-sdk/ui/faces";
import { faceAccent } from "../../../../../plugins/moss/plugins/conversation/client/openui/palette";
import { Face } from "../faces/Face";
import type { BotRow } from "../../shared/view";

/** A face's longest side, and the share of its canvas the kit fills with a 1000-unit body (`FaceCanvas`'s scale by the kit's frame). */
export const FACE = 40;
const DRAWN = 1.2 * 0.9;

type Look = Pick<BotRow, "name" | "face">;

export function lookOf(b: Look) {
  return makeBot(b.name, (b.face ?? {}) as Parameters<typeof makeBot>[1]);
}

/** From a face's middle, in points. */
export function dotOn(shape: string, top: boolean): { x: number; y: number } {
  const [x, y] = shape === "drop" || shape === "peak" ? (top ? [9, 11] : [15, 15]) : shape === "gem" ? [12, 12] : shape === "pill" ? [16, 10] : shape === "ball" ? [14, 14] : [16, 16];
  return { x: x!, y: top ? -y! : y! };
}

/** The colour the chosen bot's bar wears: its name's in the card palette (window.css), or the colour the person pinned. */
export function barColour(b: Look): string {
  const colour = faceAccent(lookOf(b));
  return colour === undefined ? "var(--ink)" : colour.startsWith("#") ? colour : `var(--bot-${colour})`;
}

export function RailFace(props: { bot: BotRow; waiting: boolean }) {
  const b = props.bot, f = b.face;
  const look = useMemo(() => lookOf(b), [b.name, f?.shape, f?.color, f?.seed]);
  const at = (top: boolean) => { const { x, y } = dotOn(look.shape, top); return { transform: `translate(${x}px, ${y}px)` }; };
  return (
    <span className="rail-face" data-shape-drawn={look.shape}>
      <Face name={b.name} {...(f !== undefined ? { face: f } : {})} mood={b.mood} size={Math.round((FACE * 1000 / (DRAWN * 2 * Math.max(look.ax, look.ay))) * 10) / 10} />
      {props.waiting ? <span className="rail-dot rail-dot--waiting" data-needs-you style={at(true)} /> : null}
      {b.unread ? <span className="rail-dot rail-dot--unread" data-unread style={at(false)} /> : null}
    </span>
  );
}
