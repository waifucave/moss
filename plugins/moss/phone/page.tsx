// The page a phone draws a bot's character in (the `figures` entry of MOSS's own parent plugin, whose parts it puts together: the avatar and the renderers): one module, built with everything it needs inside, which the engine gives a
// paired phone by its hash. The app loads it in a web view with no network, in a document of the app's own (`<div id="moss-root">`), and answers
// the page's reads of the character's files itself, from its own copies.
import type { ComponentType } from "react";
import * as live2d from "../plugins/live2d/client";
import * as vrm from "../plugins/vrm/client";
import css from "../plugins/character/client/styles.css" with { type: "text" };
import { FigurePage, type Heard } from "./figure";

type Bridged = Window & typeof globalThis & { webkit?: { messageHandlers?: { figure?: { postMessage(m: string): void } } }; mossFigure?: (m: string) => void };
const w = window as Bridged;
const style = document.createElement("style");
style.textContent = `:root { color-scheme: light dark; } html, body, #moss-root { margin: 0; height: 100%; background: transparent; } body { overflow: hidden; }\n${css}\n#moss-root > * { height: 100%; }`;
document.head.append(style);

// What a renderer drew can be copied after its frame too (`smallPicture`): it is a circle of some 200 pixels.
const context = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, kind: string, options?: object) => RenderingContext | null;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: object) {
  return context.call(this, kind, kind.startsWith("webgl") ? { ...options, preserveDrawingBuffer: true } : options);
} as typeof HTMLCanvasElement.prototype.getContext;

let port: MessagePort | undefined;
const say = (m: Heard) => { const text = JSON.stringify(m); (w.webkit?.messageHandlers?.figure ?? port)?.postMessage(text); };
const page = new FigurePage(document.getElementById("moss-root")!, {
  "moss/live2d": live2d as unknown as Record<string, ComponentType>, "moss/vrm": vrm as unknown as Record<string, ComponentType>,
}, say);
// The iPhone's app calls a function of the page; Android's hands it a port once the page is there.
w.mossFigure = (m) => page.hear(m);
w.addEventListener("message", (e) => {
  if (port !== undefined || e.ports[0] === undefined) return;
  port = e.ports[0];
  port.onmessage = (m) => { if (typeof m.data === "string") page.hear(m.data); };
  say({ type: "ready" });
});
if (w.webkit?.messageHandlers?.figure !== undefined) say({ type: "ready" });
