// A bot's portrait: the character it was given, at rest, its face and a little more, square for a circle. It is drawn once by the
// renderer that draws the figure, beside the figure itself and out of sight, and kept as the bot's setting `botPortrait`
// (`about: "portrait"`), which the engine gives every place that shows a bot small, on every device. Drawn again when the bot gets
// another character or the pack says another place for its face. What it was drawn of is `botPortraitOf`.
import type { PointMessage } from "@waifucave/moss-plugin-sdk";
import { Spot, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useState } from "react";
import { RENDERER_SPOT, useSetting, type FigureChoice } from "./choice";
import { portraitOf } from "../shared/none";

/** Its side, in pixels: sharp up to 96 points on a computer's screen and 76 on the sharpest phone. */
export const PORTRAIT_SIDE = 256;
const PICTURE = /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/;

export function BotPortrait({ bot, choice, renderer }: { bot: string; choice: FigureChoice; renderer: string }) {
  const api = usePluginApi();
  const of = useSetting<string>("botPortraitOf", bot);
  const want = portraitOf(choice.id, JSON.stringify([choice.src, choice.face ?? null]));
  const [tried, setTried] = useState<string | undefined>(undefined);
  const mount = useMemo(() => `portrait-${Math.random().toString(36).slice(2, 10)}`, [want]);
  const draws = of !== undefined && of !== want && tried !== want;
  useEffect(() => {
    if (!draws) return;
    const done = (): void => setTried(want);
    const late = setTimeout(done, 60_000);
    const off = api.points.onMessage(RENDERER_SPOT, (m: PointMessage) => {
      const v = m.value as { mount?: unknown; picture?: unknown } | null;
      if (m.from !== renderer || v === null || typeof v !== "object" || v.mount !== mount || typeof v.picture !== "string") return;
      if (v.picture.length <= 16_384 && PICTURE.test(v.picture)) void api.settings.set("botPortrait", v.picture, { bot }).then(() => api.settings.set("botPortraitOf", want, { bot })).catch(() => undefined).then(done);
      else done();
    });
    return () => { clearTimeout(late); off(); };
  }, [api, draws, mount, want, bot, renderer]);
  if (!draws) return null;
  return (
    <div className="cl-figure-portrait" aria-hidden="true" style={{ width: PORTRAIT_SIDE, height: PORTRAIT_SIDE }}>
      <Spot name={RENDERER_SPOT} spotKey={choice.format} props={{ mount, src: choice.src, file: choice.src, format: choice.format, name: choice.name, picture: PORTRAIT_SIDE, framing: { mode: "face" }, credit: "never", textureBudget: 96, ...(choice.face !== undefined ? { face: choice.face } : {}) }} fill />
    </div>
  );
}
