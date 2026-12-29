// The island's own floating card (LiquidCard), with a button's page of another origin in it. `at` draws one moment of its coming in, `play` the whole of it.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FLUID } from "../../../../plugins/moss/plugins/island/src/model/fluid";
import { cardGeometry } from "../../../../plugins/moss/plugins/island/src/model/geometry";
import { NO_NOTCH } from "../../../../plugins/moss/plugins/island/src/fixtures";
import { LiquidCard } from "../../../../plugins/moss/plugins/island/src/ui/Liquid";

const geometry = cardGeometry(NO_NOTCH, { width: 400, height: 295 }, { rounded: true });
const root = createRoot(document.querySelector("#root")!);
let n = 0;
const draw = (seconds: number) => flushSync(() => root.render(
  <LiquidCard geometry={geometry} seconds={seconds} centerX={200}>
    <div style={{ height: 220 }}>Run this command?</div>
    <iframe key={n} src={`settle-page://button/${n}`} style={{ border: "none", display: "block", width: 84, height: 35, colorScheme: "light" }} />
  </LiquidCard>,
));
Object.assign(window, {
  /** A new card, its button's page not loaded yet. */
  fresh: () => { n++; draw(0); },
  at: draw,
  play: () => new Promise<void>((end) => {
    const t0 = performance.now();
    const step = () => { const s = (performance.now() - t0) / 1000; draw(s); if (s >= FLUID.settle) end(); else requestAnimationFrame(step); };
    step();
  }),
});
