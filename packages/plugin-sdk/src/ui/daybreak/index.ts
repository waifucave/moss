// Both desktop roots use this before plugin frames exist. Keep it independent of React and the engine.
import * as face from "../faces/living-bots";
import * as shard from "../shards/shard-bots";

export type Product = "MOSS" | "MOSS Code";
export type Phase = "connecting" | "slow" | "failed" | "connected";
export type Reaction = Phase | "welcome" | "choice" | "approval" | "done";
const faceMood: Record<Reaction, face.Mood> = {
  connecting: "asleep", slow: "thinking", failed: "stuck", connected: "listening",
  welcome: "listening", choice: "idle", approval: "asking", done: "done",
};
const shardMood: Record<Reaction, shard.Mood> = {
  connecting: "thinking", slow: "working", failed: "asleep", connected: "done",
  welcome: "idle", choice: "thinking", approval: "working", done: "done",
};

export function firstShard(design?: shard.MakeOptions & { seed: string }) {
  return shard.makeBot(design?.seed ?? "session-5", design);
}

export function previewShard(picture: HTMLImageElement, design: (shard.MakeOptions & { seed: string }) | undefined, mood: shard.Mood, calm = false) {
  const dark = document.documentElement.dataset.theme === "dark" ||
    (!document.documentElement.dataset.theme && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const svg = shard.botLiveSVG(firstShard(design), { size: 116, mood, piece: dark ? "#f6f4ee" : "#282520" }).replaceAll("infinite", "1");
  const still = calm || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  picture.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(still ? svg.replaceAll(/animation:([^";]+)/g, "animation:$1 paused") : svg);
}

// Replace with look.material = "glow" when the faces kit owns this finish.
function iconGlow(bot: face.Bot, life: face.Life, dark: boolean, id: string) {
  const surface = dark ? "#1c1b19" : "#fcfbf7";
  const dim = life.dim * (dark ? .28 : .40);
  const stops = [0, .58, 1].map((offset, i) => {
    const channels = [1, 3, 5].map((at) => {
      const c = parseInt(bot.color.slice(at, at + 2), 16);
      const value = Math.round(i === 0 ? .81 * c : i === 1 ? c : c + .36 * (255 - c));
      return Math.round(value + (parseInt(surface.slice(at, at + 2), 16) - value) * dim);
    });
    return `<stop offset="${offset}" stop-color="rgb(${channels.join(",")})"/>`;
  });
  const fill = `<defs><radialGradient id="${id}" cx=".57" cy=".38" r=".61">${stops.join("")}</radialGradient></defs>`;
  return face.botSVG(bot, { size: 150, scale: 1.04, life, label: "", dark, surface })
    .replace(/<path fill="[^"]+"/, `${fill}<path fill="url(#${id})"`);
}

let serial = 0;
const sparks = [[86,64,5],[251,47,7],[288,97,3],[120,29,3],[59,122,2],[275,153,4]] as const;
export function sunrise(host: HTMLElement, product: Product, reaction: Reaction, still = false, preview?: { name: string; look: face.BotOptions }): () => void {
  const id = "dawn" + ++serial;
  const dark = document.documentElement.dataset.theme === "dark" ||
    (!document.documentElement.dataset.theme && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const calm = still || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const art = document.createElement("div");
  art.className = "day-art";
  art.setAttribute("aria-hidden", "true");
  // Only fixed geometry, kit output and locally generated identifiers enter the drawing.
  art.innerHTML = `<svg viewBox="0 0 360 216">
    <defs>
      <radialGradient id="${id}sun"><stop stop-color="#ffbf35" stop-opacity=".4"/><stop offset="1" stop-color="#ffbf35" stop-opacity=".04"/></radialGradient>
      <radialGradient id="${id}fade"><stop stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
      <mask id="${id}mist"><ellipse cx="180" cy="153" rx="180" ry="62" fill="url(#${id}fade)"/></mask>
    </defs>
    <g fill="url(#${id}sun)"><circle cx="180" cy="111" r="87"/><ellipse cx="180" cy="158" rx="98" ry="17"/></g>
    <g fill="currentColor" mask="url(#${id}mist)">
      <path opacity=".09" d="M4 160Q68 101 169 157T356 123V215H4Z"/>
      <path opacity=".16" d="M4 168Q68 132 169 165T356 151V215H4Z"/>
      <path opacity=".23" d="M4 176Q68 163 169 173T356 179V215H4Z"/>
    </g>
    ${sparks.map(([x,y,r]) => `<path fill="currentColor" transform="translate(${x} ${y}) scale(${r/6})" d="M0 -7Q1 -1 6 0Q1 1 0 7Q-1 1 -6 0Q-1 -1 0 -7Z"/>`).join("")}
    </svg>`;
  const hero = document.createElement("div");
  hero.className = "day-hero";
  art.append(hero);
  host.replaceChildren(art);
  let frame = 0;
  if (product === "MOSS Code") {
    // The core root disallows inline styles. Isolate the kit's self-contained SVG in an image.
    const picture = document.createElement("img");
    picture.alt = "";
    previewShard(picture, undefined, shardMood[reaction], calm);
    hero.append(picture);
  } else {
    const bot = face.makeBot(preview?.name ?? "MOSS", preview?.look ?? { shape: "tile", color: "coral", eyes: "round" });
    const mood = faceMood[reaction];
    const life = face.wake(bot, mood);
    for (let i = 0; i < (mood === "thinking" ? 82 : mood === "stuck" ? 39 : 27); i++) face.step(bot, life, 1/30);
    hero.innerHTML = preview ? face.botSVG(bot, { size: 150, scale: 1.04, life, label: "", dark: !!dark }) : iconGlow(bot, life, !!dark, id);
    const start = performance.now();
    let last = start;
    const tick = (now: number) => {
      if (!art.isConnected || document.hidden || now - start > 3700) return;
      if (now - last >= 40) {
        face.step(bot, life, (now - last)/1000);
        last = now;
        const pose = face.poseOf(bot, life, 150);
        const group = hero.querySelector("svg > g")!;
        const margin = (1 - face.FRAME) * 500;
        group.setAttribute("transform", `translate(${margin} ${margin}) scale(${face.FRAME}) translate(${pose.x} ${pose.y}) rotate(${pose.roll*180/Math.PI}) scale(${pose.sx} ${pose.sy}) translate(-500 ${-pose.foot})`);
        group.querySelectorAll("g > path:not([fill])").forEach((path, i) => {
          const points = pose.eyes[i];
          path.setAttribute("d", points ? "M" + points.join(" ") + "Z" : "");
        });
      }
      frame = requestAnimationFrame(tick);
    };
    if (!calm && typeof requestAnimationFrame === "function") frame = requestAnimationFrame(tick);
  }
  if (!calm) hero.classList.add("day-rise");
  return () => { if (frame) cancelAnimationFrame(frame); art.remove(); };
}

export interface Actions { environment?(): string | undefined; retry(): void; settings(devices: boolean): void }
export function connectionScreen(host: HTMLElement, app: Product, phase: Phase, actions: Actions, reason?: string, still = false) {
  host.className = "daybreak day-connect";
  host.dataset.phase = phase;
  const scene = document.createElement("div");
  scene.className = "day-scene";
  const title = document.createElement("h1");
  title.setAttribute("role", "status");
  const name = actions.environment?.() || "this computer";
  title.textContent = ({ connecting: "Connecting", slow: "Finding " + name, failed: "Can’t reach " + name, connected: "Connected" })[phase];
  const body = document.createElement("div");
  body.className = "day-body";
  body.append(scene, title);
  const brand = document.createElement("strong");
  brand.textContent = app;
  host.replaceChildren(brand, body);
  if (phase === "slow" || phase === "failed") {
    const detail = document.createElement("p");
    detail.textContent = phase === "slow" ? "Taking a little longer" : reason ?? `The local engine hasn’t started. Start ${app} again.`;
    body.append(detail);
  }
  if (phase === "failed") {
    const button = (label: string, run: () => void, primary = false) => {
      const b = document.createElement("button");
      b.textContent = label;
      if (primary) b.className = "day-primary";
      b.onclick = run;
      body.append(b);
    };
    button("Switch environment", () => actions.settings(true));
    button("Try again", actions.retry, true);
    button("Open Settings", () => actions.settings(false));
  }
  return sunrise(scene, app, phase, still);
}

export function startConnection(host: HTMLElement, product: Product, actions: Actions) {
  let phase: Phase | undefined;
  let clear = () => {};
  let reveal: ReturnType<typeof setTimeout>;
  let slow: ReturnType<typeof setTimeout>;
  let retryTimeout: ReturnType<typeof setTimeout>;
  const cancel = () => { clearTimeout(retryTimeout); clearTimeout(reveal); clearTimeout(slow); };
  function draw(next: Phase, reason?: string) {
    if (phase === next) return;
    clear();
    phase = next;
    clear = connectionScreen(host, product, next, { ...actions, retry() {
      begin();
      actions.retry();
      retryTimeout = setTimeout(() => { cancel(); draw("failed", reason); }, 6000);
    } }, reason);
  }
  function begin() {
    cancel();
    clear();
    phase = undefined;
    host.replaceChildren();
    host.className = "day-pending";
    reveal = setTimeout(() => draw("connecting"), 200);
    slow = setTimeout(() => draw("slow"), 3000);
  }
  begin();
  return {
    fail(reason?: string) { cancel(); draw("failed", reason); },
    stop(connected = false) {
      cancel();
      if (connected && phase && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        draw("connected");
        host.inert = true;
        host.classList.add("day-arrive");
        setTimeout(() => { clear(); host.remove(); }, 380);
      } else { clear(); host.remove(); }
    },
  };
}

export const levels = [
  ["ask-risky", "Ask before risky actions", "Routine reads can run freely"],
  ["ask", "Ask every time", "Check with you before each action"],
  ["read-only", "Read only", "No changes allowed"],
] as const;

export const paths = [
  ["sign", "Sign in", "Use an existing provider sign-in"],
  ["key", "Use an API key", "Your provider may charge for use"],
  ["local", "On this computer", "Check for local models"],
] as const;
export function pathHint(path: string, local?: Record<string, number>) {
  if (path === "local") {
    const count = Object.values(local ?? {}).reduce((a, b) => a + b, 0);
    return count ? `${count} local ${count === 1 ? "model" : "models"} found` : "Check for local models";
  }
  return paths.find(([id]) => id === path)?.[2] ?? "";
}

export type Path = typeof paths[number][0];
export function supportsPath(row: { local?: unknown; auth: readonly { method: string }[] }, path?: Path) {
  return !path || (path === "local" ? !!row.local :
    row.auth.some(a => path === "key" ? a.method === "api-key" : a.method !== "api-key"));
}

export function reactionFor(step: string): Reaction {
  if (step === "level" || step === "sandbox") return "approval";
  if (step === "done" || step === "shard" || step === "face") return "done";
  if (step === "welcome" || step === "inherit") return "welcome";
  return "choice";
}

export interface SharedSetup {
  ready: boolean;
  providers: string[];
  default?: { model: string };
  signedOut?: string;
  signedOutAs?: unknown;
  local?: Record<string, number>;
}

/** A sibling's checkpoint alone says nothing about credentials on this launch. */
export function sharedStep(state: SharedSetup, modelAvailable: boolean, hasLevel: boolean) {
  if (state.signedOut || state.signedOutAs || !state.providers.length) return "providers";
  const model = state.default?.model;
  if (!model || !state.ready || !modelAvailable) return "model";
  const provider = model.split("/")[0]!;
  if (state.local?.[provider] === 0) return "providers";
  return hasLevel ? "done" : "level";
}
