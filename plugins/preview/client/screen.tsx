// The live screen: baguette's chunks drawn on a canvas inside the device's frame. A press and release on one point is a tap, a drag is a swipe,
// and a printable key is typed; each goes to the host half as a point of the picture's own pixels (the host half turns them into the device's points).
import { browserDecoders, displayPoint, type Decoders } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { AvccFramingError, AvccReader } from "../shared/avcc";
import { KEY_CODES } from "../shared/protocol";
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

export interface ScreenProps {
  stream: ReadableStream<Uint8Array>;
  udid: string;
  label: string;
  call(name: string, args: unknown): Promise<unknown>;
  /** The stream ended or failed: `reason` is what the failure said, when it said anything. */
  onEnded(reason?: string): void;
  /** A line to say beside the live screen (the characters the tool can't type); empty takes it away. */
  onNotice(message: string): void;
  onProblem(message: string): void;
  /** How the panel says which characters were refused. */
  cantType(chars: string): string;
}

export function Screen({ stream, udid, label, call, onEnded, onProblem, onNotice, cantType }: ScreenProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useRef({ width: 0, height: 0 });
  const down = useRef<{ x: number; y: number } | null>(null);
  const ended = useRef(onEnded);
  const notice = useRef(onNotice);
  notice.current = onNotice;
  const problem = useRef(onProblem);
  ended.current = onEnded;
  problem.current = onProblem;

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d") ?? null;
    const decoder = new FrameDecoder(
      screenDecoders.current(),
      (p) => {
        size.current = { width: p.width, height: p.height };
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
      live = false;
      void reader.cancel().catch(() => undefined);
      decoder.close();
    };
  }, [stream]);

  /** Where a mouse event is on the picture, in the picture's own pixels. */
  const at = (e: MouseEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return displayPoint({ left: box.left, top: box.top, width: box.width, height: box.height }, size.current, e.clientX, e.clientY);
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
    const start = displayPoint(e.currentTarget.getBoundingClientRect(), size.current, from.x, from.y);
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

  return <canvas ref={canvas} className="pv__screen" data-preview="screen" role="img" aria-label={label} tabIndex={0} width={402} height={874} onMouseDown={onMouseDown} onMouseUp={onMouseUp} onKeyDown={onKeyDown} />;
}
