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
      await cdp.click(doc, aim.x, aim.y);
      await sleep(300);
      const stands = await read(BOX, "Math.round(e.getBoundingClientRect().y + e.getBoundingClientRect().height / 2)");
      const menu = await read("[role=menu]", "e.getAttribute('aria-label')");
      let then = "";
      if (menu !== undefined) { await inBox(); await sleep(400); then = (await holding(".cl-new-session, .cv-start__page")) !== undefined ? ", and the next press on the box began a New session" : ", and the next press on the box closed it"; }
      const said = "aimed at " + aim.y + ", the box stands at " + stands + ", the press " + (menu === undefined ? "opened nothing" : "opened a menu" + then);
      seenAs[said] = (seenAs[said] ?? 0) + 1;
      if (i < 2) console.error("LOOK first rounds: " + said + (menu === undefined ? "" : " (" + String(menu) + ")"));
    }
    for (const [k, n] of Object.entries(seenAs)) console.error("LOOK " + n + " of " + rounds + ": " + k);
    done.push("looked at");
    return;
`);
writeFileSync(path, s);
