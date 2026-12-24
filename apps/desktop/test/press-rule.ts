// A preload for the browser panel's tests (plugins/moss/plugins/browser-view/bunfig.toml): their stand-in browser holds a call back as the app does,
// by the app's own rule. A call that acts goes only right after a press or a key of the person's, and each press lets one through.
import { browserReach, browserRefusal } from "../src/main/ui/browser-calls";
import { SEND_INPUT_WINDOW_MS } from "../src/main/ui/brokers";

/** When the last press was that no call has taken yet. */
let pressedAt: number | undefined;
for (const type of ["pointerdown", "mousedown", "click", "keydown"]) document.addEventListener(type, () => { pressedAt = performance.now(); }, true);
(globalThis as { mossPressRule?: unknown }).mossPressRule = (call: string, args: unknown[], shown: (tab: string) => boolean): string | undefined =>
  browserRefusal(browserReach("plugin.layer.call", { call, args }, { showing: shown }), {
    background: false,
    takePress: () => { const fresh = pressedAt !== undefined && performance.now() - pressedAt <= SEND_INPUT_WINDOW_MS; pressedAt = undefined; return fresh; },
  });
