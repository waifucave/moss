// How long the app's window takes to come back once it is opened again: until the shell is drawn, and until its start page has left; and
// what that costs the machine meanwhile (the least memory left, on Linux, and the longest this process itself was kept waiting).
import { freemem } from "node:os";
import { readFileSync } from "node:fs";

const left = (): number => {
  try { return Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))![1]) / 1024; } catch { return freemem() / 2 ** 20; }
};

export function reopening(gone: () => Promise<boolean>) {
  const began = Date.now(), before = left();
  let least = before, late = 0, last = began, shellAt = 0, goneAt = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    late = Math.max(late, now - last - 100);
    last = now;
    least = Math.min(least, left());
  }, 100);
  timer.unref?.();
  return {
    shell() { shellAt = Date.now(); },
    async gone(): Promise<true | undefined> {
      if (!(await gone())) return undefined;
      goneAt = Date.now();
      clearInterval(timer);
      return true;
    },
    said(): string {
      const s = (at: number) => ((at - began) / 1000).toFixed(1);
      return `reopening: the shell drawn after ${s(shellAt)} s, the start page gone after ${s(goneAt)} s; it took ${Math.round(before - least)} MiB of the ${Math.round(before)} MiB free at most, and held this process up for ${(late / 1000).toFixed(1)} s at most`;
    },
  };
}
