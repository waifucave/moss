// Temporary: a press on the message box as soon as it is drawn after Back, many times (removed again before this branch is joined).
import { readFileSync, writeFileSync } from "node:fs";
const path = "scripts/acceptance/code-turns-step.ts";
let s = readFileSync(path, "utf8");
const a = "  const part = async (what: string, run: () => Promise<string>) => {\n";
if (s.split(a).length !== 2) throw new Error("the part's start isn't there once");
s = s.replace(a, () => a + `    if (!what.startsWith("keys from the message box")) return;
    void run;
    const rounds = Number(process.env.LOOK_ROUNDS ?? "40");
    const seenAs: Record<string, number> = {};
    for (let i = 0; i < rounds; i++) {
      await open();
      const doc = await drawn("the message box", BOX);
      ctx.pressKey!("n", [MOD]);
      await drawn("the New session page", ".cl-new-session, .cv-start__page");
      await cdp.evaluate(doc, "(() => { window.__look = undefined; const watch = () => { const e = document.querySelector('.cl-agent-tab[data-place=main] .cl-composer textarea, .cl-composer textarea'); if (e === null || document.querySelector('.cl-new-session, .cv-start__page') !== null) return requestAnimationFrame(watch); const r = e.getBoundingClientRect(); window.__look = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; }; watch(); })()");
      await chord((await drawn("the sidebar", ".cl-sidebar"))!, "[", "BracketLeft", 219);
      let aim: { x: number; y: number } | undefined;
      for (let n = 0; n < 1500 && aim === undefined; n++) { aim = await cdp.evaluate(doc, "window.__look") as never; if (aim === undefined) await sleep(4); }
      if (aim === undefined) { seenAs["no box"] = (seenAs["no box"] ?? 0) + 1; continue; }
      await sleep(100);
      // The same height, over the environment's name: inside the box as it was first drawn.
      const x = Number(await read(".cl-composer__under [data-place=environment], .cl-composer__under [data-place=computer]", "Math.round(e.getBoundingClientRect().x + e.getBoundingClientRect().width / 2)"));
      const had = await cdp.evaluate(doc, "(() => { const b = document.elementFromPoint(" + x + "," + aim.y + "); return b === null ? 'nothing' : b.tagName; })()");
      const pill = await cdp.evaluate(doc, "document.elementFromPoint(" + x + "," + aim.y + ")?.closest('[data-place]')?.getAttribute('aria-label') ?? ''");
      await cdp.click(doc, x, aim.y);
      await sleep(300);
      const menu = await read("[role=menu]", "e.getAttribute('aria-label')");
      let then = "";
      if (menu !== undefined) {
        // As the row goes on: the terminal's key, then a press on the box.
        await chord(doc, "j", "KeyJ", 74);
        await sleep(700);
        const at = await cdp.centerOf(doc, BOX);
        const where = String(await cdp.evaluate(doc, "(() => { const r = (q) => { const e = document.querySelector(q); if (e === null) return 'none'; const b = e.getBoundingClientRect(); return [b.x, b.y, b.right, b.bottom].map(Math.round).join(' '); }; const n = [...document.querySelectorAll('[role=menu] button, [role=menu] [role^=menuitem]')].find((e) => /New session/.test(e.textContent)); const q = n === undefined ? 'none' : (() => { const b = n.getBoundingClientRect(); return [b.x, b.y, b.right, b.bottom].map(Math.round).join(' '); })(); return 'menu ' + r('[role=menu]') + '; its New session ' + q + '; the pill ' + r('.cl-composer__under [data-place=environment]') + '; the box ' + r('.cl-composer textarea'); })()"));
        if (i < 3) console.error("LOOK places: " + where + "; the middle " + JSON.stringify(at));
        const under = at === undefined ? "" : String(await cdp.evaluate(doc, "document.elementFromPoint(" + at.x + "," + at.y + ")?.closest('button')?.textContent ?? 'the box'"));
        await inBox();
        await sleep(500);
        then = ", the terminal's key and a press on the box's middle met " + JSON.stringify(under) + " and " + ((await holding(".cl-new-session, .cv-start__page")) !== undefined ? "began a New session" : "stayed");
        await open();
        if ((await holding(".cl-term, .cl-term__hint")) !== undefined) { await chord(await inBox(), "j", "KeyJ", 74); await sleep(300); }
      }
      void had;
      const said = "aimed at " + aim.y + ", over " + (pill === "" ? "the box" : "the environment's pill") + ", the press opened " + (menu === undefined ? "nothing" : "a menu" + then);
      seenAs[said] = (seenAs[said] ?? 0) + 1;
      if (i < 2) console.error("LOOK first rounds: x " + x + ", " + said);
    }
    for (const [k, n] of Object.entries(seenAs)) console.error("LOOK " + n + " of " + rounds + ": " + k);
    done.push("looked at");
    return;
`);
writeFileSync(path, s);
