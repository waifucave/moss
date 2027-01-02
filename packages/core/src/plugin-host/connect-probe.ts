// For one measurement: what the engine does as a plugin process starts, step by step.
let steps: string[] | undefined, at = 0, main = 0, began = 0;
const cpu = (): number => { const t = process.threadCpuUsage(); return (t.user + t.system) / 1000; };
export function beginConnect(): void { steps = []; began = at = performance.now(); main = cpu(); }
export function connectStep(name: string): void {
  if (steps === undefined) return;
  const now = performance.now(), m = cpu();
  steps.push(`${name} ${(now - at).toFixed(1)}/${(m - main).toFixed(1)}`);
  at = now; main = m;
}
export function endConnect(key: string): string { const s = steps ?? []; steps = undefined; return `[connect-probe] ${key} ${(at - began).toFixed(1)} ms in all (wall/main thread's cpu): ${s.join(", ")}`; }
