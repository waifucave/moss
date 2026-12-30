// Temporary: what the two reds of run 52810348096 are made of (removed again before this branch is joined). Patches the checked-out head in place.
import { readFileSync, writeFileSync } from "node:fs";
const root = process.argv[2]!;
function sub(path: string, pairs: [string, string][]): void {
  let s = readFileSync(`${root}/${path}`, "utf8");
  for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`${path}: not found: ${a.slice(0, 80)}`); s = s.replace(a, () => b); }
  writeFileSync(`${root}/${path}`, s);
}
// 1. The moment "one log on both" is said: what each computer holds, what it may tell of, and what it shows; and again once its drive has it.
sub("packages/core/src/sync/tests/earlier-shown.test.ts", [[
  `    expect(conversation(w.host("Studio"))).toEqual(["one", "three", "two"]);
    expect(conversation(w.host("Laptop"))).toEqual(["one", "three", "two"]);
  }, 30_000);

  test("delivered: shown`,
  `    const look = () => JSON.stringify((["Laptop", "Studio"] as const).map((n) => [n, w.host(n).head("b_alpha"), w.host(n).length("b_alpha"), conversation(w.host(n))]));
    const first = look();
    const whole = conversation(w.host("Laptop")).length === 3 && conversation(w.host("Studio")).length === 3;
    if (!whole) { await w.host("Laptop").settled("b_alpha"); await w.host("Studio").settled("b_alpha"); }
    console.log(whole ? "LOOK whole" : \`LOOK short \${first} then \${look()}\`);
    expect(conversation(w.host("Studio"))).toEqual(["one", "three", "two"]);
    expect(conversation(w.host("Laptop"))).toEqual(["one", "three", "two"]);
  }, 30_000);

  test("delivered: shown`,
]]);
// 2. Who sends the Plugins page back to its list, and whether the page itself is made anew.
const entry = "plugins/moss/plugins/plugin-index/client/entry.tsx";
let s = readFileSync(`${root}/${entry}`, "utf8"), n = 0;
s = s.replaceAll("setOpen(null)", () => `(console.warn("LOOK back ${++n} " + performance.now()), setOpen(null))`);
s = s.replace(`  const open: string | undefined = keptOpen ?? undefined;`, `  const open: string | undefined = keptOpen ?? undefined;
  useEffect(() => { console.warn("LOOK page made " + performance.now() + " open " + String(keptOpen)); return () => console.warn("LOOK page gone " + performance.now()); }, []); // eslint-disable-line`);
s = s.replace(`        // The plugin went (removed meanwhile): back to the list.`, `        console.warn("LOOK get failed " + String((err as Error)?.message ?? err) + " " + performance.now());
        // The plugin went (removed meanwhile): back to the list.`);
if (n < 5 || !s.includes("LOOK page made") || !s.includes("LOOK get failed")) throw new Error("entry.tsx not patched");
writeFileSync(`${root}/${entry}`, s);
sub("scripts/acceptance/example-steps.ts", [[
  `  await openDetail(cdp, name);
  await clickTree(cdp, "Turn off", "button", "Turn off");
  await until(\`\${id} off\``,
  `  const TRACE = \`(() => { if (window.__look) { window.__look.length = 0; return true; } const log = window.__look = []; const say = (t) => log.push(Math.round(performance.now()) + " " + t);
    const state = () => { const d = document.querySelector(".cl-plugin-index__detail"); const bar = d === null ? "" : [...d.querySelectorAll(".cl-plugin-index__actions button")].map((b) => { const r = b.getBoundingClientRect(); return b.innerText + "@" + Math.round(r.left) + "-" + Math.round(r.right); }).join(","); return (d ? "detail " + bar : document.querySelector(".cl-plugin-index__opening") ? "opening" : document.querySelector("[data-plugins-view]") ? "list" : "no page"); };
    let was = ""; const step = () => { const now = state(); if (now !== was) { was = now; say(now); } requestAnimationFrame(step); }; step();
    for (const t of ["pointerdown", "pointerup", "click"]) document.addEventListener(t, (e) => { const b = e.target.closest ? e.target.closest("button") : null; say(t + " " + Math.round(e.clientX) + "," + Math.round(e.clientY) + " on " + (b ? "button " + b.innerText : e.target.tagName + "." + e.target.className)); }, true); return true; })()\`;
  let lost = 0;
  const rounds = Number(process.env.LOOK_ROUNDS ?? "0");
  for (let i = 0; i < rounds; i++) {
    await openDetail(cdp, name);
    for (const d of await treeDocs(cdp)) await cdp.evaluate(d.session, TRACE).catch(() => undefined);
    const from = cdp.console.length;
    await clickTree(cdp, "Turn off", "button", "Turn off");
    await until(\`\${id} off\`, 20_000, async () => ((await stateOf(rpc, id)) === "off" ? true : undefined));
    let pressed = "pressed";
    // As the harness presses (down and up at once), or as long as a person's press takes, from the place it was aimed at.
    const hold = Number(process.env.LOOK_HOLD ?? "0");
    if (hold === 0) await clickTree(cdp, "Remove…", "button", "Remove", 5_000).catch((e: unknown) => { pressed = "no button: " + String((e as Error).message).slice(0, 60); });
    else for (const d of await treeDocs(cdp)) {
      const at = await cdp.centerOf(d.session, "button", "Remove").catch(() => undefined);
      if (at === undefined) continue;
      const send = (type: string, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }), buttons }, d.session);
      await send("mouseMoved", 0); await send("mousePressed", 1); await sleep(hold); await send("mouseReleased", 0);
      break;
    }
    const card = await until("the card", 2_000, async () => (await rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "change" && c.change === "plugin-remove")).catch(() => undefined);
    const seen: string[] = [];
    for (const d of await treeDocs(cdp)) { const t = await cdp.evaluate(d.session, "window.__look ? JSON.stringify(window.__look) : null").catch(() => null); if (typeof t === "string" && t.length > 2) seen.push(t); }
    if (card === undefined) lost++;
    console.error(\`LOOK round \${i} \${card === undefined ? "NO CARD" : "card"} \${pressed} :: \${seen.join(" ")} :: \${cdp.console.slice(from).filter((e) => e.text.includes("LOOK")).map((e) => e.text).join(" | ")}\`);
    if (card !== undefined) { await ctx.denyCard(card.id); await until("the card answered", 20_000, async () => ((await rpc.request<{ cards: Card[] }>("card.list")).cards.some((c) => c.id === card.id) ? undefined : true)); }
    for (const d of await treeDocs(cdp)) await cdp.evaluate(d.session, "document.querySelector('.cl-page__head [aria-label=\"All plugins\"]')?.click()").catch(() => undefined);
    await rpc.request("plugin.setEnabled", { id, enabled: true });
    await until(\`\${id} on again\`, 60_000, async () => ((await stateOf(rpc, id)) === "running" ? true : undefined));
    await sleep(700);
  }
  if (rounds > 0) console.error(\`LOOK \${lost} of \${rounds} rounds had no card\`);
  await openDetail(cdp, name);
  await clickTree(cdp, "Turn off", "button", "Turn off");
  await until(\`\${id} off\``,
]]);
