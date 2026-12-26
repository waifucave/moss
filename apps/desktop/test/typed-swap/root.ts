// The window's root, as far as a change of its document goes: the frames as apps/desktop/src/core/root.ts has them, and its own `giveKeyboard`.
import { giveKeyboard } from "../../src/core/keyboard";
import { WAIT } from "../../../../packages/plugin-sdk/src/ui/hand-over";

const frameFor = (doc: string) => {
  const f = document.createElement("iframe");
  f.src = `typed-page://moss/?doc=${doc}`;
  f.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0";
  return f;
};
let shown: HTMLIFrameElement;
const loaded = (f: HTMLIFrameElement) => new Promise<void>((r) => { f.addEventListener("load", () => r(), { once: true }); document.body.append(f); });
function nextMessage(word: string) {
  return new Promise<void>((resolve) => {
    window.addEventListener("message", function heard(e) {
      if (e.data !== word) return;
      window.removeEventListener("message", heard);
      resolve();
    });
  });
}
Object.assign(window, {
  focused: nextMessage("focused"),
  waiting: nextMessage(WAIT),
  first: async () => { shown = frameFor("old"); await loaded(shown); shown.focus(); shown.contentWindow!.postMessage("focus", "*"); },
  again: async () => {
    const old = shown, frame = frameFor("new");
    frame.style.opacity = "0.001";
    frame.inert = true;
    old.contentWindow!.postMessage("leaving", "*");
    await loaded(frame);
    await new Promise<void>((r) => giveKeyboard(frame, () => { frame.style.opacity = frame.style.pointerEvents = ""; old.remove(); shown = frame; r(); }));
  },
});
