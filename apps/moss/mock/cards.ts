// What waits for the person in the mockup, and each one's page: in the app the engine makes that page and MOSS's main process serves it
// sealed. Here it is a plain page of ours with the same place and room.
import { outline, side } from "../src/window/conversation/corners";
export interface SampleCard { id: string; bot: string; title: string; line: string; code?: string; rows?: [string, string][]; answers: string[]; colour: string }
export const SAMPLE_CARDS: SampleCard[] = [
  { id: "card-build", bot: "pip", title: "Run a command?", line: "Pip wants to clear the old build folder.", code: "rm -rf build/", rows: [["Risk", "Deletes a folder"], ["Environment", "Studio"]], answers: ["Allow", "Always allow", "Deny"], colour: "sky" },
  { id: "card-mail", bot: "wren", title: "Send an email?", line: "Wren wants to send the moved invitation.", rows: [["To", "the book club"], ["Subject", "Thursday instead"]], answers: ["Send", "Don't send"], colour: "sky" },
];
const said = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const cardPage = (c: SampleCard): string => `<!doctype html><meta charset="utf-8"><title>${said(c.title)}</title>
<script>document.write('<link rel="stylesheet" href="/window.css?theme=' + (parent.document.querySelector('link[href*="theme=dark"]') ? "dark" : "light") + '"><style>button { color-scheme: ' + (parent.document.querySelector('link[href*="theme=dark"]') ? "dark" : "light") + '; }</style>')</script>
<style>
:root { color-scheme: normal !important; }
html, body { margin: 0; min-height: 0; height: auto; overflow: hidden; background: transparent !important; }
main { display: grid; gap: 12px; padding: 0 1px 1px; color: var(--text); font: 15px/1.4 -apple-system, system-ui, sans-serif; }
p { margin: 0; } h1 { margin: 0 0 -8px; font-size: 15px; font-weight: 600; }
pre { margin: 0; padding: 9px 12px; border-radius: 15px; corner-shape: superellipse(1.65); background: color-mix(in srgb, var(--text) 6%, transparent); font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; } dt { color: var(--muted); } dd { margin: 0; text-align: end; }
div { display: grid; gap: 6px; } div[data-two] { grid-template-columns: 1fr 1fr; }
section { display: grid; gap: 12px; } dl[hidden] { display: none; }
button.more, button.more:hover { justify-self: start; display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 9px 0 12px; border-radius: 14px; background: color-mix(in srgb, var(--text) 8%, transparent); color: var(--muted); font-size: 13px; } button.more:hover { background: color-mix(in srgb, var(--text) 14%, transparent); }
.more svg { transition: rotate 0.2s; } .more[aria-expanded="true"] svg { rotate: 180deg; }
button { height: 36px; border: 0; border-radius: 18px; background: var(--bot-${c.colour}); color: #000; font: inherit; cursor: pointer; }
button:hover { background: color-mix(in srgb, var(--bot-${c.colour}) 88%, var(--text)); }
div > button:last-child { background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--muted); } div > button:last-child:hover { background: color-mix(in srgb, var(--text) 16%, transparent); }
</style>
<main><script>if (frameElement?.closest(".box-card")) document.write(${JSON.stringify(`<h1>${said(c.title)}</h1>`)})</script><p>${said(c.line)}</p>${c.code === undefined ? "" : `<pre>${said(c.code)}</pre>`}${c.rows === undefined ? "" : `<section><button type="button" class="more" aria-expanded="false">Details<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg></button><dl hidden>${c.rows.map(([a, b]) => `<dt>${said(a)}</dt><dd>${said(b)}</dd>`).join("")}</dl></section>`}
<div${c.answers.length === 2 ? " data-two" : ""}>${c.answers.map((a) => `<button type="button">${said(a)}</button>`).join("")}</div></main>
<script>
const main = document.querySelector("main"), tell = (what, body) => fetch(location.pathname + "/" + what, { method: "POST", body });
new ResizeObserver(() => tell("height", Math.ceil(main.getBoundingClientRect().height) + " " + location.search.slice(1))).observe(main);
// Every button is Apple's continuous pill, as a message of one line is.
${side}
${outline}
if (CSS.supports("border-shape", "shape(from 0px 0px, line to 1px 1px, close)")) {
  const sizes = new ResizeObserver((all) => { for (const { target } of all) if (target.offsetHeight > 0) target.style.borderShape = outline(target.offsetWidth, target.offsetHeight); });
  for (const b of document.querySelectorAll("button")) sizes.observe(b);
}
const more = document.querySelector(".more");
if (more) more.onclick = () => { const open = more.getAttribute("aria-expanded") !== "true"; more.setAttribute("aria-expanded", String(open)); more.nextElementSibling.hidden = !open; };
for (const b of document.querySelectorAll("button:not(.more)")) b.onclick = () => tell("answer", b.textContent);
</script>`;
