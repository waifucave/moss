import { makeBot } from "../../../packages/plugin-sdk/src/ui/shards/shard-bots";

// The Code identity will come from the shard creator's setting here.
export function codeShard() {
  return makeBot("MOSS Code");
}

export type CodeRow = { id: string; title: string; backend: string; state: "Working" | "Waiting" };
export type CodeView = { sessions: CodeRow[]; agents: string[]; folder?: string };
export type CodeMenuBridge = {
  read(): Promise<CodeView>;
  resize(height: number, reduced: boolean): void;
  pick(): Promise<string | undefined>;
  open(id?: string): Promise<void>;
  start(backend: string, prompt: string): Promise<boolean>;
};

type Session = { id: string; title?: string; backend?: string; status: string; archived?: boolean; needsYou?: { cards: number; questions: number } };

export function activeCode(sessions: Session[]): CodeRow[] {
  return sessions.flatMap<CodeRow>(s => {
    if (s.archived || s.status === "stopped" || s.status === "failed") return [];
    const asks = s.needsYou && (s.needsYou.cards > 0 || s.needsYou.questions > 0);
    if (!asks && !["starting", "prompting", "cancelling"].includes(s.status)) return [];
    return [{ id: s.id, title: s.title || "New session", backend: s.backend ?? "Code", state: asks ? "Waiting" : "Working" }];
  }).sort((a, b) => Number(b.state === "Waiting") - Number(a.state === "Waiting"));
}

export function shardMood(rows: CodeRow[]) {
  return rows.some(s => s.state === "Waiting") ? "asking" : rows.length ? "working" : "idle";
}

// The tiny cut consists of closed straight-line polygons. Rasterise just those pieces
// for the template, leaving the seams transparent at menu-bar size.
export function shardPixels(dark: boolean) {
  const size = 36;
  const pixels = new Uint8Array(size * size * 4);
  const unit = 880 / size;
  for (const piece of codeShard().tiny.pieces) {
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
