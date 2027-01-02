// A bot's portrait: the character it was given, at rest, its face and a little more, square for a circle. It is drawn once by the
// renderer that draws the figure, out of sight, and kept as the bot's setting `botPortrait` (`about: "portrait"`): whose picture it is, a line
// break, the picture. The engine gives it to every place that shows a bot small, and to the person's other devices.
//
// It is drawn where there is none of the bot's character yet, and again where that character's own files changed on this environment since
// (`botPortraitSeen`: what the kept one stands for here). Another environment may have other files of the character; each draws again only for a
// change of its own, so two never go on answering each other.
import type { PointMessage } from "@waifucave/moss-plugin-sdk";
import { Spot, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useState } from "react";
import { againMs, RENDERER_SPOT, useFigure, useSetting, type FigureChoice } from "./choice";
import { given, keptPortrait, portraitOf, seenPortrait } from "../shared/none";

/** Its side, in pixels: sharp up to 96 points on a computer's screen and 76 on the sharpest phone. */
export const PORTRAIT_SIDE = 256;
/** How long one drawing may take (a machine without graphics draws slowly, and nobody waits for it), and when one that didn't come is tried again. */
export const PORTRAIT_MS = 5 * 60_000, PORTRAIT_AGAIN_MS = 10 * 60_000;
/** How often its renderer is asked to say the picture again: it says it once, and this part may not have been listening yet. */
export const PORTRAIT_ASK_MS = 3_000;
const PICTURE = /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/;

export function BotPortrait({ bot, choice, renderer }: { bot: string; choice: FigureChoice; renderer: string }) {
  const api = usePluginApi();
  const kept = useSetting<string>("botPortrait", bot), seen = useSetting<string>("botPortraitSeen", bot);
  const want = seenPortrait(choice.id, JSON.stringify([choice.version ?? choice.src, choice.face ?? null]));
  const [tried, setTried] = useState<string | undefined>(undefined);
  const mount = useMemo(() => `portrait-${Math.random().toString(36).slice(2, 10)}`, [want, tried]);
  const known = kept !== undefined && seen !== undefined, has = known && keptPortrait(kept) === choice.id;
  // One that came from another environment stands for this one's files as they are now.
  const taken = has && seen !== want && !seen!.startsWith(seenPortrait(choice.id, ""));
  useEffect(() => { if (taken) void api.settings.set("botPortraitSeen", want, { bot }).catch(() => undefined); }, [api, taken, want, bot]);
  const draws = known && !(has && (seen === want || taken)) && tried !== want;
  useEffect(() => {
    if (!draws) return;
    const over = (why: string): void => { console.error(`the portrait isn't drawn: ${why}`); setTried(want); };
    const late = setTimeout(() => over("it took too long"), PORTRAIT_MS);
    const asks = setInterval(() => void api.points.send(RENDERER_SPOT, { mount, ask: "report" }, { to: renderer }).catch(() => undefined), PORTRAIT_ASK_MS);
    let heard = false, live = true, saves: ReturnType<typeof setTimeout> | undefined;
    const off = api.points.onMessage(RENDERER_SPOT, (m: PointMessage) => {
      const v = m.value as { mount?: unknown; picture?: unknown; failed?: unknown } | null;
      if (m.from !== renderer || v === null || typeof v !== "object" || v.mount !== mount || heard) return;
      if (typeof v.failed === "string") { heard = true; return over(v.failed.slice(0, 200)); }
      if (typeof v.picture !== "string") return;
      heard = true;
      if (v.picture.length > 16_384 || !PICTURE.test(v.picture)) return over("the renderer gave no picture that can be kept");
const keep = (tries: number): void => void api.settings.set("botPortrait", portraitOf(choice.id, v.picture as string), { bot }).then(() => api.settings.set("botPortraitSeen", want, { bot })).then(() => { if (live) setTried(want); }, (e: unknown) => {
        if (!live) return;
        if (tries >= 6) return over(`it couldn't be kept (${e instanceof Error ? e.message : String(e)})`);
        saves = setTimeout(() => keep(tries + 1), againMs(tries));
      });
      keep(0);
    });
    return () => { live = false; clearTimeout(late); clearTimeout(saves); clearInterval(asks); off(); };
  }, [api, draws, mount, want, bot, renderer, choice.id]);
  // One that didn't come is tried again while its page is open.
  useEffect(() => {
    if (tried === undefined) return;
    const t = setTimeout(() => setTried(undefined), PORTRAIT_AGAIN_MS);
    return () => clearTimeout(t);
  }, [tried]);
  if (!draws) return null;
  return (
    <div className="cl-figure-portrait" aria-hidden="true" style={{ width: PORTRAIT_SIDE, height: PORTRAIT_SIDE }}>
      <Spot name={RENDERER_SPOT} spotKey={choice.format} props={{ mount, src: choice.src, file: choice.src, format: choice.format, name: choice.name, picture: PORTRAIT_SIDE, framing: { mode: "face" }, credit: "never", textureBudget: 96, ...(choice.face !== undefined ? { face: choice.face } : {}) }} fill />
    </div>
  );
}

/** Only the portrait of a bot's character, for a bot that has none yet while its chat isn't open. */
export function PortraitOnly({ bot }: { bot: string }) {
  const figure = given(useSetting<string>("botFigure", bot));
  const { shown, formats, ready } = useFigure(figure);
  const format = shown === undefined ? undefined : formats.find((f) => f.format === shown.format);
  if (!ready || figure === "" || shown === undefined || shown.id !== figure || format === undefined) return null;
  return <BotPortrait bot={bot} choice={shown} renderer={format.renderer} />;
}
