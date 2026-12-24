// The stand-in browser of the tests holds a call back as the app does (apps/desktop/src/main/ui/browser-calls.ts, the app's own rule, read from
// there): a call that acts goes only right after a press or a key of the person's in the panel, and each press lets one through.
import { browserReach, browserRefusal } from "../../../../../apps/desktop/src/main/ui/browser-calls";
import { SEND_INPUT_WINDOW_MS } from "../../../../../apps/desktop/src/main/ui/brokers";
import { appRule } from "../gallery/fake-api";

/** When the last press was that no call has taken yet. */
let pressedAt: number | undefined;

export function installPressRule(): void {
  for (const type of ["pointerdown", "mousedown", "click", "keydown"]) document.addEventListener(type, () => { pressedAt = performance.now(); }, true);
  appRule.refuses = (call, args, shown) => browserRefusal(browserReach("plugin.layer.call", { call, args }, { showing: shown }), {
    background: false,
    takePress: () => { const fresh = pressedAt !== undefined && performance.now() - pressedAt <= SEND_INPUT_WINDOW_MS; pressedAt = undefined; return fresh; },
  });
}
