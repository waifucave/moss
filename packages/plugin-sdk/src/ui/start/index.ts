import { kitText } from "../kit-text";
// The page an app window opens on, and the way it becomes the app: a small grey logo that breathes on a plain page, a card at the
// bottom when there is something to say, and, once the app is there, the logo turning gold and a soft ring running out from it with
// the app inside. No React and no engine: both desktop roots use it before anything else runs.
import { startInside, type Product } from "./mark";
import { poseAt, WARP_MS, warp } from "./warp";

export type { Product } from "./mark";
export type Phase = "starting" | "slow" | "failed";
/** Something else the page has to say, on the same card: its title, a sentence, and what the person can do. */
export interface StartNotice {
  title: string;
  line: string;
  /** The filled button. */
  action?: { label: string; run(): void };
  /** "Keep waiting", which puts the card away. */
  wait?: boolean;
  /** Another environment, and the settings. */
  others?: boolean;
}
export interface Actions { environment?(): string | undefined; retry(): void; settings(devices: boolean): void }

/** The logo comes this long after the page does. An app that is ready before that opens without it. */
const LOGO_MS = 200;
const SLOW_MS = 3000;
const CARD_DOWN_MS = 400;
/** A frame of the leaving that takes this long means the computer can't draw it: the app is shown at once. */
const FRAME_MS = 400;
let serial = 0;

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
/** The renderers that are programs: Chromium's own, Mesa's two, Windows' and macOS's. */
export const DRAWN_BY_PROGRAM = /swiftshader|llvmpipe|softpipe|basic render|software/i;
let chip: boolean | undefined;
/** Whether a graphics chip draws this window. Without one the ring, a bend of the whole window sixty times a second, takes many seconds of
 *  every core, and the app under it answers nobody until it is drawn. Such a computer gets no fast WebGL, or one that a program draws and
 *  that carries the program's name. Asked once in a window's life; `again` asks anew. */
export function drawnByChip(again = false): boolean {
  if (chip !== undefined && !again) return chip;
  try {
    const gl = document.createElement("canvas").getContext("webgl", { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null;
    const named = gl?.getExtension("WEBGL_debug_renderer_info");
    chip = gl !== null && !(named && DRAWN_BY_PROGRAM.test(String(gl.getParameter(named.UNMASKED_RENDERER_WEBGL))));
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch { chip = false; }
  return chip;
}
const away = () => document.visibilityState === "hidden" || document.documentElement.hasAttribute("data-moss-paused");

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** Fills the page unless the window's own HTML already did. */
export function startHost(host: HTMLElement, product: Product): HTMLElement {
  host.classList.add("start");
  host.dataset.app = product;
  if (!host.querySelector(".start-page")) host.innerHTML = startInside(product, `start-${++serial}-`);
  host.dataset.phase = "starting";
  return host;
}

/** What there is to say, as a card in the window's bottom centre. It stays up while its words change; closed by the person it stays
 *  away until the state does. */
export function startCard(host: HTMLElement, product: Product, actions: Actions) {
  const card = element("section", "start-card");
  const words = element("div");
  words.setAttribute("role", "status");
  const title = element("h1");
  const line = element("p");
  words.append(title, line);
  const buttons = element("div", "start-actions");
  const close = element("button", "start-close");
  close.type = "button";
  close.setAttribute("aria-label", kitText("moss.kit.setup.close"));
  close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  close.onclick = () => down();
  card.append(words, buttons, close);
  host.append(card);
  const down = () => { const was = card.hasAttribute("data-up"); card.removeAttribute("data-up"); return was; };
  const action = (label: string, run: () => void, className = "") => {
    const b = element("button", className, label);
    b.type = "button";
    b.onclick = run;
    return b;
  };
  const others = () => [
    action(kitText("moss.kit.setup.change"), () => actions.settings(true)),
    action(kitText("moss.kit.setup.settings"), () => actions.settings(false)),
  ];
  return {
    down,
    /** `raise`: the card comes up, also where the person had closed it. */
    tell(n: StartNotice, raise: boolean) {
      title.textContent = n.title;
      line.textContent = n.line;
      buttons.replaceChildren(
        ...(n.action !== undefined ? [action(n.action.label, () => n.action!.run(), "start-primary")] : []),
        ...(n.wait === true ? [action(kitText("moss.kit.setup.wait"), () => down(), "start-wide")] : []),
        ...(n.others === true ? others() : []),
      );
      if (raise) card.setAttribute("data-up", "");
    },
    say(phase: Phase, reason?: string) {
      if (phase === "starting") { down(); return; }
      const failed = phase === "failed";
      title.textContent = failed ? kitText("moss.kit.setup.reach", { name: actions.environment?.() || kitText("moss.kit.setup.here") }) : kitText("moss.kit.setup.starting");
      line.textContent = failed ? reason ?? kitText("moss.kit.setup.failed", { product }) : kitText("moss.kit.setup.waiting");
      buttons.replaceChildren(...(failed ? [
        action(kitText("moss.kit.setup.retry"), actions.retry, "start-primary"),
        ...others(),
      ] : [action(kitText("moss.kit.setup.wait"), () => down())]));
      card.setAttribute("data-up", "");
    },
  };
}

export function startConnection(host: HTMLElement, product: Product, actions: Actions) {
  const written = host.querySelector(".start-page") !== null;
  startHost(host, product);
  const began = performance.now();
  // A page written in the window's HTML has been up since before this ran: its logo's own fade says whether it was seen.
  const seen = () => written ? getComputedStyle(host.querySelector(".start-mark")!).opacity !== "0" : performance.now() - began >= LOGO_MS;
  let phase: Phase | "told" = "starting";
  let told: StartNotice | undefined;
  let why: string | undefined;
  let slow: ReturnType<typeof setTimeout>;
  let retrying: ReturnType<typeof setTimeout>;
  const cancel = () => { clearTimeout(slow); clearTimeout(retrying); };
  const card = startCard(host, product, { ...actions, retry() {
    const reason = why;
    begin();
    actions.retry();
    retrying = setTimeout(() => { cancel(); draw("failed", reason); }, 6000);
  } });
  function draw(next: Phase, reason?: string) {
    if (phase === next && why === reason) return;
    phase = next;
    why = reason;
    host.dataset.phase = next;
    card.say(next, reason);
  }
  function begin() {
    cancel();
    draw("starting");
    slow = setTimeout(() => draw("slow"), SLOW_MS);
  }
  begin();
  return {
    fail(reason?: string) { cancel(); draw("failed", reason); },
    /** Says `n` on the card; undefined: nothing any more, and the page waits as at first. The same matter told again changes its words in place,
     *  and a card the person closed stays away. */
    say(n: StartNotice | undefined) {
      if (n === undefined) { if (phase === "told") begin(); return; }
      cancel();
      const was = phase === "told" ? told : undefined;
      const same = was !== undefined && was.title === n.title && was.action?.label === n.action?.label;
      told = n;
      if (same && was.line === n.line) return;
      phase = host.dataset.phase = "told";
      // The button runs what was said last, also where the words stayed the same.
      card.tell(n.action === undefined ? n : { ...n, action: { label: n.action.label, run: () => told?.action?.run() } }, !same);
    },
    /** `connected`: the app is there under the page. */
    stop(connected = false) {
      cancel();
      if (!connected || away() || !seen()) { host.remove(); return; }
      // The app takes every press and key from here on, its title bar's too.
      host.dataset.leaving = "";
      host.querySelector(".start-drag")?.remove();
      // Whatever goes wrong with the drawing, the page never stays over an app that is there.
      const go = () => { try { leave(host); } catch (err) { host.remove(); console.error(err); } };
      if (card.down() && !calm()) setTimeout(go, CARD_DOWN_MS); else go();
    },
  };
}

/** The leaving, once. It ends at once when the window is put away, and nothing of it is left. */
function leave(host: HTMLElement): void {
  const light = Number(getComputedStyle(host.querySelector(".start-grey")!).opacity) || .14;
  const still = calm() || !drawnByChip();
  const draw = still ? fade(host, light) : warp(host, light);
  const end = still ? 600 : WARP_MS;
  const start = performance.now();
  let frame = 0;
  const done = () => {
    cancelAnimationFrame(frame);
    clearTimeout(last);
    document.removeEventListener("visibilitychange", hidden);
    document.removeEventListener("moss:visibilitychange", hidden);
    host.remove();
  };
  const hidden = () => { if (away()) done(); };
  const last = setTimeout(done, end + 1000);
  document.addEventListener("visibilitychange", hidden);
  document.addEventListener("moss:visibilitychange", hidden);
  let before = start;
  const tick = () => {
    const now = performance.now(), t = now - start;
    if (now - before > FRAME_MS) { done(); return; }
    before = now;
    if (t >= end || !host.isConnected) { done(); return; }
    draw(t);
    frame = requestAnimationFrame(tick);
  };
  tick();
}

/** With reduced motion, or no graphics chip, the gold logo fades into the app. */
export function fade(host: HTMLElement, light: number): (t: number) => void {
  const grey = host.querySelector<SVGElement>(".start-grey")!;
  const gold = host.querySelector<SVGElement>(".start-gold")!;
  return (t) => {
    const { gold: g } = poseAt(Math.min(t, 399), 0);
    gold.style.opacity = String(g);
    grey.style.opacity = String(light * (1 - g));
    host.style.opacity = String(1 - Math.min(1, Math.max(0, (t - 350) / 250)));
  };
}

/** The page held still, for the apps' pictures: a state, or a moment of the leaving in milliseconds. */
export type StartState = Phase | number;
export function startStill(host: HTMLElement, product: Product, state: StartState, environment: string): () => void {
  startHost(host, product);
  host.querySelector<HTMLElement>(".start-mark")!.style.animation = "none";
  if (typeof state === "number") {
    host.dataset.leaving = "";
    warp(host, .15)(state);
  } else {
    host.dataset.phase = state;
    startCard(host, product, { environment: () => environment, retry() {}, settings() {} }).say(state);
  }
  return () => { host.replaceChildren(); host.className = ""; };
}
