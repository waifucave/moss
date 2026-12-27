import { kitText } from "../../../packages/plugin-sdk/src/ui/kit-text";
import { oneOfEach, type VersionOf } from "@waifucave/moss-plugin-sdk/chat-versions";
import type { AtWorkRow } from "../../../packages/app-release/src/menu-work";
import { readShard, shardBot } from "@waifucave/moss-plugin-sdk/ui/shards";

export function codeShard(value?: string) {
  return shardBot(readShard(value));
}

export type CodeRow = { id: string; title: string; untitled?: true; folder: string; state: "Working" | "Needs you" | "Done" | "Stopped" | "Failed" };
export type CodeView = { sessions: CodeRow[]; language?: string; design?: string; atWork?: AtWorkRow[] };
export type CodeMenuBridge = {
  read(): Promise<CodeView>;
  resize(height: number, reduced: boolean): void;
  open(id?: string): Promise<boolean>;
  /** Stops one that uses this computer now. */
  stop(session: string): Promise<boolean>;
};

type Session = { id: string; title?: string; root?: string; status: string; updatedAt?: number; archived?: boolean; sideOf?: string; chat?: VersionOf["chat"]; needsYou?: { cards: number; questions: number } };

export function recentCode(sessions: Session[]): CodeRow[] {
  const asks = (s: Session) => (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0;
  const active = (s: Session) => asks(s) || ["starting", "prompting", "cancelling", "ready"].includes(s.status);
  return oneOfEach(sessions.filter(s => !s.archived && s.sideOf === undefined).map(s => ({ ...s, title: s.title, chat: s.chat, needsYou: s.needsYou, updatedAt: s.updatedAt ?? 0 })) as (Session & VersionOf)[])
    .sort((a, b) => Number(active(b)) - Number(active(a)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .map(s => ({
      id: s.id, title: s.title?.trim() || kitText("moss.kit.codeMenu.new"), ...(!s.title?.trim() ? { untitled: true as const } : {}),
      folder: s.root?.split("/").filter(Boolean).at(-1) ?? "",
      state: asks(s) ? "Needs you" : active(s) ? "Working" : s.status === "failed" ? "Failed" : s.status === "stopped" ? "Stopped" : "Done",
    }));
}

export function shardMood(rows: CodeRow[]) {
  return rows.some(s => s.state === "Needs you") ? "asking" : rows.some(s => s.state === "Working") ? "working" : "idle";
}

// The tiny cut consists of closed straight-line polygons. Rasterise just those pieces
// for the template, leaving the seams transparent at menu-bar size.
export function shardPixels(dark: boolean, design?: string, scale: 1 | 2 = 2) {
  const size = 18 * scale;
  const pixels = new Uint8Array(size * size * 4);
  const unit = 880 / size;
  for (const piece of codeShard(design).tiny.pieces) {
    const points = piece.slice(1, -1).split(" L").map(pair => pair.split(" ").map(Number));
    for (let y = 0; y < size; y++) {
      const row = 60 + (y + .5) * unit;
      const edges: number[] = [];
      points.forEach(([x1 = 0, y1 = 0], i) => {
        const [x2 = 0, y2 = 0] = points[(i + 1) % points.length]!;
        if ((y1 > row) !== (y2 > row)) edges.push(x1 + (x2 - x1) * (row - y1) / (y2 - y1));
      });
      edges.sort((a, b) => a - b);
      for (let x = 0; x < size; x++) {
        if (edges.filter(edge => edge < 60 + (x + .5) * unit).length % 2 === 0) continue;
        const ink = dark ? 255 : 0;
        pixels.set([ink, ink, ink, 255], (size * y + x) * 4);
      }
    }
  }
  return pixels;
}
