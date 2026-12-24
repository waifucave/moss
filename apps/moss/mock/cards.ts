// What waits for the person in the mockup, and each one's page: in the app the engine makes that page and MOSS's main process serves it
// sealed. Here it is a plain page of ours with the same place and room.
export interface SampleCard { id: string; bot: string; title: string; line: string; code?: string; rows?: [string, string][]; answers: string[]; colour: string }
export const SAMPLE_CARDS: SampleCard[] = [
  { id: "card-build", bot: "pip", title: "Run a command?", line: "Pip wants to clear the old build folder.", code: "rm -rf build/", rows: [["Risk", "Deletes a folder"], ["Environment", "Studio"]], answers: ["Allow", "Always allow", "Deny"], colour: "#E07050" },
  { id: "card-mail", bot: "wren", title: "Send an email?", line: "Wren wants to send the moved invitation.", rows: [["To", "the book club"], ["Subject", "Thursday instead"]], answers: ["Send", "Don't send"], colour: "#5B95E8" },
];
const said = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const cardPage = (c: SampleCard): string => `<!doctype html><meta charset="utf-8"><title>${said(c.title)}</title>
<script>document.write('<link rel="stylesheet" href="/window.css?theme=' + (parent.document.querySelector('link[href*="theme=dark"]') ? "dark" : "light") + '">')</script>
<style>
:root { color-scheme: normal !important; }
html, body { margin: 0; min-height: 0; height: auto; overflow: hidden; background: transparent !important; }
main { display: grid; gap: 12px; padding: 0 1px 1px; color: var(--text); font: 15px/1.4 -apple-system, system-ui, sans-serif; }
p { margin: 0; } h1 { margin: 0 0 -8px; font-size: 15px; font-weight: 600; }
pre { margin: 0; padding: 9px 12px; border-radius: 15px; corner-shape: superellipse(1.65); background: color-mix(in srgb, var(--text) 6%, transparent); font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; } dt { color: var(--muted); } dd { margin: 0; text-align: end; }
div { display: grid; gap: 6px; } div[data-two] { grid-template-columns: 1fr 1fr; }
button { height: 36px; border: 0; border-radius: 18px; background: color-mix(in srgb, ${c.colour} 24%, transparent); color: var(--text); font: inherit; cursor: pointer; }
button:hover { background: color-mix(in srgb, ${c.colour} 34%, transparent); }
button:last-child { background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--muted); } button:last-child:hover { background: color-mix(in srgb, var(--text) 16%, transparent); }
</style>
<main><script>if (frameElement?.closest(".box-card")) document.write(${JSON.stringify(`<h1>${said(c.title)}</h1>`)})</script><p>${said(c.line)}</p>${c.code === undefined ? "" : `<pre>${said(c.code)}</pre>`}${c.rows === undefined ? "" : `<dl>${c.rows.map(([a, b]) => `<dt>${said(a)}</dt><dd>${said(b)}</dd>`).join("")}</dl>`}
<div${c.answers.length === 2 ? " data-two" : ""}>${c.answers.map((a) => `<button type="button">${said(a)}</button>`).join("")}</div></main>
<script>
const main = document.querySelector("main"), tell = (what, body) => fetch(location.pathname + "/" + what, { method: "POST", body });
new ResizeObserver(() => tell("height", String(Math.ceil(main.getBoundingClientRect().height)))).observe(main);
for (const b of document.querySelectorAll("button")) b.onclick = () => tell("answer", b.textContent);
</script>`;
