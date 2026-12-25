// The live screen: baguette's chunks drawn on a canvas inside the device's frame. A press and release on one point is a tap, a drag is a swipe,
// and a printable key is typed; each goes to the host half as a point of the picture's own pixels (the host half turns them into the device's points).
import { browserDecoders, displayPoint, type Decoders } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type MouseEvent } from "react";
import { AvccFramingError, AvccReader } from "../shared/avcc";
import { KEY_CODES, type AgentEvent, type Device } from "../shared/protocol";
import { FrameDecoder } from "./decode";

/** The decoders the screen uses: the browser's own; tests give theirs. */
export const screenDecoders: { current: () => Decoders } = { current: () => browserDecoders() };

/** A drag longer than this many CSS pixels is a swipe, not a tap. */
const SWIPE_PX = 10;

/** The tool types plain US-ASCII only: what it can type, in runs, and the characters it can't (each once). */
export function typable(text: string): { runs: string[]; refused: string } {
  const ascii = /[\t\n\x20-\x7e]+/g;
  return { runs: text.match(ascii) ?? [], refused: [...new Set(text.replace(ascii, "").split(""))].join("") };
}

export function fitScreen(width: number, height: number, availableWidth: number, availableHeight: number) {
  const scale = Math.min(1, availableWidth / width, availableHeight / height);
  return { width: width * scale, height: height * scale, scale };
}

const QUARTER: Readonly<Record<string, number>> = { "landscape-left": 90, "portrait-upside-down": 180, "landscape-right": 270 };

/** A part of the picture's width and height as the part of the turned screen, which a person sees. */
export function seenPart(p: { x: number; y: number }, degrees: number): { x: number; y: number } {
  return degrees === 90 ? { x: 1 - p.y, y: p.x } : degrees === 180 ? { x: 1 - p.x, y: 1 - p.y } : degrees === 270 ? { x: p.y, y: 1 - p.x } : p;
}

/** Where a click on the turned picture is, in the picture's own pixels. */
export function picturePoint(box: { left: number; top: number; width: number; height: number }, size: { width: number; height: number }, degrees: number, clientX: number, clientY: number) {
  if (degrees === 0) return displayPoint(box, size, clientX, clientY);
  const x = clientX - box.left, y = clientY - box.top;
  if (degrees === 180) return displayPoint({ left: 0, top: 0, width: box.width, height: box.height }, size, box.width - x, box.height - y);
  const flat = { left: 0, top: 0, width: box.height, height: box.width };
  return degrees === 90 ? displayPoint(flat, size, y, box.width - x) : displayPoint(flat, size, box.height - y, x);
}

/** How long a mark of an agent's touch fades. */
const MARK_MS = 600;

export interface ScreenProps {
  /** How the simulator's screen is turned: the picture itself comes unturned. */
  turn?: string;
  /** An agent's touch, shown where it is. */
  touch?: AgentEvent["touch"];
  device: Device | undefined;
  liveInput: boolean;
  stream: ReadableStream<Uint8Array>;
  udid: string;
  label: string;
  call(name: string, args: unknown): Promise<unknown>;
  /** The stream ended or failed: `reason` is what the failure said, when it said anything. */
  onPicture(): void;
  onEnded(reason?: string): void;
  /** A line to say beside the live screen (the characters the tool can't type); empty takes it away. */
  onNotice(message: string): void;
  onProblem(message: string): void;
  /** How the panel says which characters were refused. */
  cantType(chars: string): string;
}

export function Screen({ turn, touch: agent, device, liveInput, stream, udid, label, call, onPicture, onEnded, onProblem, onNotice, cantType }: ScreenProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const size = useRef({ width: 0, height: 0 });
  const available = useRef({ width: Infinity, height: Infinity });
  // A picture that is wide already is turned already.
  const degrees = useRef(0);
  const turned = () => (size.current.width > size.current.height && turn !== "portrait-upside-down" ? 0 : QUARTER[turn ?? ""] ?? 0);
  const down = useRef<{ x: number; y: number } | null>(null);
  const ended = useRef(onEnded);
  const notice = useRef(onNotice);
  notice.current = onNotice;
  const problem = useRef(onProblem);
  ended.current = onEnded;
  problem.current = onProblem;

  const fit = () => {
    const el = canvas.current, box = glass.current;
    if (!el || !box || !size.current.width) return;
    const { width: w, height: h } = size.current;
    const native = device?.points ? Math.min(device.points.width, device.points.height) / Math.min(w, h) : 1 / (device?.scale ?? 3);
    const by = degrees.current = turned();
    const across = by === 90 || by === 270;
    const seen = fitScreen((across ? h : w) * native, (across ? w : h) * native, available.current.width, available.current.height);
    box.style.width = seen.width + "px";
    box.style.height = seen.height + "px";
    el.style.width = (across ? seen.height : seen.width) + "px";
    el.style.height = (across ? seen.width : seen.height) + "px";
    el.style.transform = by === 0 ? "" : `translate(-50%, -50%) rotate(${by}deg)`;
    el.style.position = by === 0 ? "" : "absolute";
    el.style.left = el.style.top = by === 0 ? "" : "50%";
    el.style.borderRadius = (device?.radius ?? 0) * seen.scale + "px";
  };
  const layout = useRef(fit);
  layout.current = fit;
  useEffect(() => layout.current(), [turn]);

  const [mark, setMark] = useState<AgentEvent["touch"]>();
  useEffect(() => {
    setMark(agent);
    if (agent === undefined) return;
    // The last mark of a touch fades; one whose end never came goes too.
    const timer = setTimeout(() => setMark(undefined), agent.up ? MARK_MS : 12_000);
    return () => clearTimeout(timer);
  }, [agent]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d") ?? null;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        available.current = entry.contentRect;
        layout.current();
      }
    });
    if (glass.current?.parentElement) observer.observe(glass.current.parentElement);
    const decoder = new FrameDecoder(
      screenDecoders.current(),
      (p) => {
        if (!size.current.width) onPicture();
        if (p.width !== size.current.width || p.height !== size.current.height) {
          size.current = { width: p.width, height: p.height };
          layout.current();
        }
        if (el !== null) {
          if (el.width !== p.width) el.width = p.width;
          if (el.height !== p.height) el.height = p.height;
        }
        ctx?.drawImage(p.source, 0, 0);
        p.close();
      },
      (m) => problem.current(m),
    );
    const reader = stream.getReader();
    const avcc = new AvccReader();
    let live = true;
    void (async () => {
      let reason: string | undefined;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || !live) break;
          for (const c of avcc.push(value)) decoder.push(c);
        }
      } catch (err) {
        // Only a framing error is "garbled": the bytes weren't baguette's. Any other failure is the stream stopping, with its reason.
        if (err instanceof AvccFramingError) {
          if (live) problem.current("garbled");
          return;
        }
        reason = err instanceof Error && err.message !== "" ? err.message : undefined;
      }
      if (live) ended.current(reason);
    })();
    return () => {
      observer.disconnect();
      live = false;
      void reader.cancel().catch(() => undefined);
      decoder.close();
    };
  }, [stream]);

  /** Where a mouse event is on the picture, in the picture's own pixels. */
  const at = (e: MouseEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return picturePoint(box, size.current, degrees.current, e.clientX, e.clientY);
  };

  const finger = useRef<number | null>(null);
  const touch = (e: PointerEvent<HTMLCanvasElement>, phase: "down" | "move" | "up") => {
    if (phase === "down") {
      if (e.button !== 0 || finger.current !== null || !size.current.width) return;
      finger.current = e.pointerId;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      e.currentTarget.focus();
    } else if (finger.current !== e.pointerId) return;
    if (phase === "up") finger.current = null;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(rect.left, Math.min(rect.right - 0.01, e.clientX));
    const y = Math.max(rect.top, Math.min(rect.bottom - 0.01, e.clientY));
    const pt = picturePoint(rect, size.current, degrees.current, x, y);
    if (pt) void call("touch", { udid, phase, x: pt.x, y: pt.y, frameWidth: size.current.width, frameHeight: size.current.height });
  };

  const onMouseDown = (e: MouseEvent<HTMLCanvasElement>) => {
    down.current = { x: e.clientX, y: e.clientY };
  };

  const onMouseUp = (e: MouseEvent<HTMLCanvasElement>) => {
    const from = down.current;
    down.current = null;
    const to = at(e);
    if (from === null || to === undefined) return;
    const frame = { frameWidth: size.current.width, frameHeight: size.current.height };
    const moved = Math.hypot(e.clientX - from.x, e.clientY - from.y) > SWIPE_PX;
    if (!moved) {
      void call("tap", { udid, x: to.x, y: to.y, ...frame });
      return;
    }
    const start = picturePoint(e.currentTarget.getBoundingClientRect(), size.current, degrees.current, from.x, from.y);
    if (start !== undefined) void call("swipe", { udid, fromX: start.x, fromY: start.y, toX: to.x, toY: to.y, ...frame });
  };

  // Typing: each key is its own command to the device, so printable keys that come while one is on its way are joined into the next, in order.
  const pending = useRef("");
  const inflight = useRef(false);
  const flush = () => {
    if (inflight.current || pending.current === "") return;
    const text = pending.current;
    pending.current = "";
    const { runs, refused } = typable(text);
    notice.current(refused === "" ? "" : cantType(refused));
    if (runs.length === 0) return;
    inflight.current = true;
    void Promise.all(runs.map((run) => Promise.resolve(call("type", { udid, text: run })))).finally(() => {
      inflight.current = false;
      flush();
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // The keys a field needs besides text go as keys, after the text typed before them; any other special key is dropped quietly.
    if ((KEY_CODES as readonly string[]).includes(e.key)) {
      e.preventDefault();
      // Text typed before it goes first, through the same split.
      const text = pending.current;
      pending.current = "";
      if (text !== "") {
        const { runs, refused } = typable(text);
        notice.current(refused === "" ? "" : cantType(refused));
        for (const run of runs) void call("type", { udid, text: run });
      }
      void call("key", { udid, code: e.key });
      return;
    }
    if (e.key.length !== 1) return;
    e.preventDefault();
    pending.current += e.key;
    flush();
  };

  return <div ref={glass} className="pv__glass"><canvas ref={canvas} className="pv__screen" data-preview="screen" role="img" aria-label={label} tabIndex={0} width={0} height={0}
    onPointerDown={liveInput ? (e) => touch(e, "down") : undefined}
    onPointerMove={liveInput ? (e) => touch(e, "move") : undefined}
    onPointerUp={liveInput ? (e) => touch(e, "up") : undefined}
    onPointerCancel={(e) => touch(e, "up")} onLostPointerCapture={(e) => touch(e, "up")}
    onMouseDown={liveInput ? undefined : onMouseDown} onMouseUp={liveInput ? undefined : onMouseUp} onKeyDown={onKeyDown} />
    {mark?.points.map((p, i) => {
      const at = seenPart(p, degrees.current);
      return <span key={i} className="pv__touch" data-preview="agent-touch" data-up={mark.up} aria-hidden="true" style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }} />;
    })}
  </div>;
}
