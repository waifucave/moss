// Somebody who types on in a box while the window loads anew under them (a plugin switched on): every key to whatever has the window's keyboard, never to the box
// itself, and afterwards the box must have all of it, in order and once, with the cursor behind it.
//
// Only in a window that has the focus as a person's has. In any other the browser itself takes the focus from a box as soon as a frame of the page gets a new
// process, a plugin's here, with no load of the window at all. Measured on Electron 45, bare, beside a focused window, which never lost a key: on Linux it is
// enough to bring the page to the front; on a Mac only a window that is really shown and in front keeps it, and an acceptance run shows none there.
import type { Cdp } from "./cdp";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What a box has (its words, where the selection begins and ends, more), with each accent cut from its letter ("´é") counted and put right: the limit named in
 *  the SDK's hand-over.ts. All of them stand before the cursor. */
export function accentsJoined(has: string): { has: string; cut: number } {
  const cut = has.split("´é").length - 1;
  if (cut === 0) return { has, cut };
  const [value, start, end, ...rest] = JSON.parse(has) as [string, number, number, ...unknown[]];
  return { has: JSON.stringify([value.replaceAll("´é", "é"), start - cut, end - cut, ...rest]), cut };
}

/** Types a digit about every 90 ms, now and then a face, a letter put together from an accent and its key, one taken back again and a step to the left and
 *  back; `stop` gives all that was typed, and how many accents were in it. */
export function typesOn(cdp: Cdp): { stop(): Promise<{ typed: string; accents: number }> } {
  const page = cdp.mainPage();
  if (page === undefined) throw new Error("the window has no page to type in");
  let typed = "", accents = 0, over = false;
  const key = async (n: number, pressed = n % 5 === 0) => {
    const k = String(n % 10);
    // Most as the emoji panel and dictation put it in, one in five as a key.
    if (!pressed) { await cdp.send("Input.insertText", { text: k }, page); typed += k; await sleep(80); return; }
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: k, code: `Digit${k}`, windowsVirtualKeyCode: 48 + (n % 10), ...(type === "keyDown" ? { text: k, unmodifiedText: k } : {}) }, page);
    typed += k;
    await sleep(80);
  };
  const typing = (async () => {
    // Never less than one of each.
    for (let n = 0; !over || n < 10; n++) {
      await key(n);
      if (n % 5 === 4) {
        await cdp.send("Input.insertText", { text: "🙂" }, page);
        typed += "🙂";
        await sleep(80);
      }
      if (n % 10 === 7) {
        // Each counts, and once: a letter and Backspace; to the left and to the right again.
        await key(8, true);
        typed = typed.slice(0, -1);
        for (const [k, code] of [["Backspace", 8], ["ArrowLeft", 37], ["ArrowRight", 39]] as const) {
          for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }, page);
          await sleep(40);
        }
      }
      if (n % 10 === 9) {
        await cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 }, page);
        await sleep(120);
        await cdp.send("Input.insertText", { text: "é" }, page);
        typed += "é";
        accents++;
        await sleep(80);
      }
    }
  })();
  typing.catch(() => undefined);
  return { stop: async () => { over = true; await typing; await sleep(300); return { typed, accents }; } };
}
