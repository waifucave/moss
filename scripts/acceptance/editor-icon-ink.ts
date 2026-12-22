// Compare the workbench's actual web font with the kit in the same Chromium process.
// The canvases are detached. Only the name and coverage error of a drawing are returned.
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import { editorThemes } from "../release/editor-icons";
import { FIRST } from "../release/icon-font";

export function editorInkCheck(): string {
  const { names } = editorThemes();
  const master = names.map((name, i) => [name, FIRST + i, art.paths[name]]);
  return `(async () => {
    const glyphs = ${JSON.stringify(master)};
    const side = 192;
    const c = document.createElement('canvas');
    c.width = c.height = side;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const pixels = () => ctx.getImageData(0, 0, side, side).data;
    ctx.font = side + 'px "pi-moss-controls"';
    ctx.textAlign = "left";
    ctx.direction = "ltr";
    if (![...document.fonts].some(f => f.family.includes('pi-moss-controls') && f.status === 'loaded')) throw new Error('Missing product font');
    const changed = [];
    let worst = 0;
    for (const [name, code, d] of glyphs) {
      ctx.clearRect(0, 0, side, side);
      ctx.fillText(String.fromCodePoint(code), 0, side * 7 / 8);
      const actual = pixels();
      ctx.clearRect(0, 0, side, side);
      ctx.save();
      ctx.scale(side / ${art.grid}, side / ${art.grid});
      ctx.lineWidth = ${art.stroke};
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.stroke(new Path2D(d));
      ctx.restore();
      const reference = pixels();
      let ink = 0, difference = 0;
      for (let i = 3; i < reference.length; i += 4) {
        ink += reference[i];
        difference += Math.abs(reference[i] - actual[i]);
      }
      const error = ink ? difference / ink : 1;
      worst = Math.max(worst, error);
      // A ninth of the stroke would already move an edge almost a full pixel at 8x.
      if (error > 0.10) changed.push([name, Number(error.toFixed(3))]);
      if (code % 32 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { count: glyphs.length, worst, changed };
  })()`;
}
