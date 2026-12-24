// A thread's profile as DevTools and Bun write it, in words: what start-cost.ts and screen-joined.ts print of a thread that is held up.
export interface Profile { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]; samples: number[]; timeDeltas: number[] }
/** Where a thread was: milliseconds by function, itself alone and with all it called. */
export function sayProfile(what: string, p: Profile, lines: [number, number]): void {
  const node = new Map(p.nodes.map((n) => [n.id, n])), parent = new Map(p.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id] as const)));
  const name = (id: number): string => { const c = node.get(id)!.callFrame; return `${c.functionName || "(anonymous)"} ${c.url.split("/").slice(-3).join("/")}:${c.lineNumber + 1}`; };
  const idle = new Set(p.nodes.filter((n) => n.callFrame.functionName === "(idle)").map((n) => n.id));
  const self = new Map<string, number>(), within = new Map<string, number>();
  let all = 0, looks = 0;
  p.samples.forEach((id, i) => {
    if (idle.has(id)) return;
    // (A gap between two looks is time the thread slept, or was held by the system: it counts as one look.)
    const ms = Math.min(p.timeDeltas[i] ?? 0, 2_000) / 1000;
    all += ms;
    looks++;
    self.set(name(id), (self.get(name(id)) ?? 0) + ms);
    const path = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) path.add(name(at));
    for (const n of path) within.set(n, (within.get(n) ?? 0) + ms);
  });
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`).join("\n");
  console.log(`--- profile ${what}: ${all.toFixed(0)} ms in ${looks} looks\n--- by itself\n${top(self, lines[0])}\n--- with what it called\n${top(within, lines[1])}`);
}
