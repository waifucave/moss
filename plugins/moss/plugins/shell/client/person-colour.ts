// The person's own colour in this window: the one they picked for their first bot when MOSS was set up. What this look accents
// (the running dots, the send button) wears it; everything else stays neutral. It is a variable of the window's own
// (`--cl-person`, its text `--cl-person-ink`), never the theme's accent, which stays ink on paper (docs/brand.md rule 3).
import { botFaceLook, faceAccentPaint, useCore, type BotFaceProps } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useState } from "react";

interface Bot { name?: unknown; face?: unknown; madeBy?: { kind?: unknown }; createdAt?: unknown }

/** The bot set up at the start: the one MOSS came with, else the oldest. */
export function firstBot(bots: readonly Bot[]): Bot | undefined {
  const made = (b: Bot) => (typeof b.createdAt === "number" ? b.createdAt : Infinity);
  return bots.find((b) => b.madeBy?.kind === "default") ?? bots.reduce<Bot | undefined>((a, b) => (a === undefined || made(b) < made(a) ? b : a), undefined);
}

/** The window's variables for a bot's colour, or none for no bot (the text colour then stands in, in the stylesheets). */
export function personColour(bot: Bot | undefined): Record<string, string> {
  if (bot === undefined || typeof bot.name !== "string") return {};
  const face = bot.face !== null && typeof bot.face === "object" ? (bot.face as BotFaceProps["face"]) : undefined;
  const { color } = botFaceLook(bot.name, face);
  const paint = faceAccentPaint(color);
  // The neutral bot's colour is a pair (black in light, white in dark): the surface is always its other end.
  const ink = paint?.ink ?? "var(--moss-color-surface)";
  // A mark on it (the send button's arrow) needs 3:1 where words need 4.5:1: white wherever that reads.
  return { "--cl-person": color, "--cl-person-ink": ink, "--cl-person-mark": whiteReads(color) ? "#FFFFFF" : ink };
}

/** Whether a white mark reads on a colour (3:1). */
function whiteReads(color: string): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex === undefined) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 3;
}

/** How long a change of any bot waits before the records are read again: a working bot says it changes many times a minute. */
const AGAIN_MS = 3_000;

/** The colour, read once and again a moment after a bot changed (its colour may have). */
export function usePersonColour(): Record<string, string> {
  const core = useCore();
  const [bots, setBots] = useState<readonly Bot[]>([]);
  useEffect(() => {
    if (core === undefined) return;
    let live = true;
    const read = () => void Promise.resolve(core.call("bot.records", {})).then((r: { bots?: Bot[] } | undefined) => { if (live && Array.isArray(r?.bots)) setBots(r.bots); }, () => undefined);
    read();
    let again: ReturnType<typeof setTimeout> | undefined;
    const stop = core.on?.("bot_changed", () => { again ??= setTimeout(() => { again = undefined; read(); }, AGAIN_MS); });
    return () => { live = false; clearTimeout(again); stop?.(); };
  }, [core]);
  return useMemo(() => personColour(firstBot(bots)), [bots]);
}
