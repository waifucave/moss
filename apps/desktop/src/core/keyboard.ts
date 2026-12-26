// The keyboard goes to the document that takes the place of the one somebody is typing in (root.ts `reloadIn`; what the two documents do is in the SDK's hand-over.ts).

/** The words between the two (the SDK's hand-over.ts says what each means). */
const KEYBOARD = "moss:keyboard", WAIT = "moss:wait", NOW = "moss:now", YOURS = "moss:yours", TAKEN = "moss:taken";

/** The new document has said nothing for this long: the change is made as it is. */
const SILENT_MS = 1_000;

/** `change` once `frame` has the keyboard. It is moved from here, never by the document itself, and only when that says now is the moment. */
export function giveKeyboard(frame: HTMLIFrameElement, change: () => void): void {
  frame.inert = false;
  frame.style.pointerEvents = "none";
  const done = () => {
    window.removeEventListener("message", heard);
    clearTimeout(limit);
    // Loaded again meanwhile: the one after it has its own change.
    if (!frame.isConnected) return;
    if (document.activeElement !== frame) frame.focus();
    change();
  };
  const heard = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data === TAKEN) return done();
    if (e.data !== WAIT && e.data !== NOW) return;
    clearTimeout(limit);
    limit = setTimeout(done, SILENT_MS);
    if (e.data === NOW && frame.isConnected) { frame.focus(); frame.contentWindow?.postMessage(YOURS, "*"); }
  };
  let limit = setTimeout(done, SILENT_MS);
  window.addEventListener("message", heard);
  frame.contentWindow?.postMessage(KEYBOARD, "*");
}
