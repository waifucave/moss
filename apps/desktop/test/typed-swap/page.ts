// A page with a message box, and the SDK's own hand-over in it as every document of the window has it (packages/plugin-sdk/src/ui/index.tsx `trackFocus`).
import { follow, leave } from "../../../../packages/plugin-sdk/src/ui/hand-over";

const box = document.querySelector("textarea")!;
let last: HTMLElement | undefined;
const { arrived } = follow((el) => { last = el; });
window.addEventListener("focus", () => { arrived(true); queueMicrotask(() => { if (document.activeElement === document.body) last?.focus(); }); });
window.addEventListener("message", (e) => {
  if (e.data === "focus") { box.focus(); if (document.activeElement === box) window.parent.postMessage("focused", "*"); }
  if (e.data === "leaving") leave("old", box);
});
// Both pages run in one renderer. Put the new box's mount-time focus request exactly between the old box's beforeinput and input.
Object.assign(window, {
  focusDuringNextEdit: () => box.addEventListener("beforeinput", () => {
    const next = window.parent[1]!.document.querySelector("textarea")!;
    next.dataset.before = box.value;
    next.focus();
    box.addEventListener("input", () => { next.dataset.after = box.value; }, { once: true });
  }, { once: true }),
});
// The message box draws its words anew when they come from the old page, and takes longer than one letter follows the other.
box.addEventListener("input", (e) => { if (!e.isTrusted) for (const t = performance.now(); performance.now() - t < 60;); });
