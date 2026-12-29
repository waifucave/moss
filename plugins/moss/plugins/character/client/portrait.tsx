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
import { RENDERER_SPOT, useFigure, useSetting, type FigureChoice } from "./choice";
import { given, keptPortrait, portraitOf, seenPortrait } from "../shared/none";

/** Its side, in pixels: sharp up to 96 points on a computer's screen and 76 on the sharpest phone. */
export const PORTRAIT_SIDE = 256;
const PICTURE = /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/;

export function BotPortrait({ bot, choice, renderer }: { bot: string; choice: FigureChoice; renderer: string }) {
  const api = usePluginApi();
  const kept = useSetting<string>("botPortrait", bot), seen = useSetting<string>("botPortraitSeen", bot);
  const want = seenPortrait(choice.id, JSON.stringify([choice.version ?? choice.src, choice.face ?? null]));
  const [tried, setTried] = useState<string | undefined>(undefined);
  const mount = useMemo(() => `portrait-${Math.random().toString(36).slice(2, 10)}`, [want]);
  const known = kept !== undefined && seen !== undefined, has = known && keptPortrait(kept) === choice.id;
  // One that came from another environment stands for this one's files as they are now.
  const taken = has && seen !== want && !seen!.startsWith(seenPortrait(choice.id, ""));
  useEffect(() => { if (taken) void api.settings.set("botPortraitSeen", want, { bot }).catch(() => undefined); }, [api, taken, want, bot]);
  const draws = known && !(has && (seen === want || taken)) && tried !== want;
  useEffect(() => {
    if (!draws) return;
    const done = (): void => setTried(want);
    const late = setTimeout(done, 60_000);
    const off = api.points.onMessage(RENDERER_SPOT, (m: PointMessage) => {
      const v = m.value as { mount?: unknown; picture?: unknown } | null;
      if (m.from !== renderer || v === null || typeof v !== "object" || v.mount !== mount || typeof v.picture !== "string") return;
      if (v.picture.length <= 16_384 && PICTURE.test(v.picture)) void api.settings.set("botPortraitSeen", want, { bot }).then(() => api.settings.set("botPortrait", portraitOf(choice.id, v.picture as string), { bot })).catch(() => undefined).then(done);
      else done();
    });
    return () => { clearTimeout(late); off(); };
  }, [api, draws, mount, want, bot, renderer, choice.id]);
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
