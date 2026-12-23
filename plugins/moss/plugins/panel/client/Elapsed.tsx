// How long something runs, counted on while it does, or took.
import { useEffect, useState } from "react";

/** `9s`, `1m 09s`, `2h 15m 00s`; `brief` leaves the seconds of an hour out. */
export function lasted(ms: number, brief = false): string {
  const s = Math.max(0, Math.floor(ms / 1_000));
  const two = (v: number) => String(v).padStart(2, "0");
  if (s < 60) return `${s}s`;
  if (s < 3_600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`;
  return `${Math.floor(s / 3_600)}h ${two(Math.floor((s % 3_600) / 60))}m${brief ? "" : ` ${two(s % 60)}s`}`;
}

export function Elapsed({ from, to, brief = false }: { from: number; to?: number; brief?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (to !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [to]);
  return <span className="cl-session__meta cl-session__time">{lasted((to ?? now) - from, brief)}</span>;
}
